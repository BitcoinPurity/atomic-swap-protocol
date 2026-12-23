use crate::recovery_authorization::{counter, fields, hash, number};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser private receipt transport")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn event(v: &Value, at: u64) -> Result<VerifiedEvent, JsValue> {
    purity_wire::verify(
        text(v)?.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())
}
fn entries<'a>(s: &'a Value, key: &str, max: usize) -> Result<&'a [Value], JsValue> {
    match s["private_material"].get(key) {
        None => Ok(&[]),
        Some(v) => {
            let a = v.as_array().ok_or_else(invalid)?;
            if a.is_empty() || a.len() > max {
                return Err(invalid());
            }
            Ok(a)
        }
    }
}
fn ascii(v: &Value, max: usize) -> Result<(), JsValue> {
    let s = text(v)?;
    if s.is_empty() || s.len() > max || !s.bytes().all(|b| (33..=126).contains(&b)) {
        return Err(invalid());
    }
    Ok(())
}
fn urls(v: &Value) -> Result<Vec<String>, JsValue> {
    let a = v.as_array().ok_or_else(invalid)?;
    if a.is_empty() || a.len() > 8 {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for url in a {
        crate::private_history::source(
            &json!({"relay_url":url,"subscription_id":"receipt","cursor":"receipt"}),
        )?;
        let s = text(url)?.to_owned();
        if !seen.insert(s.clone()) {
            return Err(invalid());
        }
        result.push(s);
    }
    Ok(result)
}
fn latest(s: &Value, revision: u64) -> Result<&Value, JsValue> {
    entries(s, "local_receipt_proposals", 32)?
        .iter()
        .rev()
        .find(|p| number(&p["source_revision"]).is_ok_and(|r| r < revision))
        .ok_or_else(invalid)
}
fn inner(s: &Value, id: &Value, rev: u64, at: u64) -> Result<VerifiedEvent, JsValue> {
    let p = latest(s, rev)?;
    let e = event(&p["event_json"], at)?;
    if *id != format!("{}:RECEIPT_PROPOSE", e.id()) {
        return Err(invalid());
    }
    Ok(e)
}
fn gate(s: &Value, id: &Value, rev: u64, at: u64) -> Result<VerifiedEvent, JsValue> {
    if s["state"]["recovery_only"] != false
        || s["state"]["ready_sent"] != true
        || s["state"]["watch_installed"] != true
        || s["runtime"]["watch"]["paused"] != false
        || ["first", "second"]
            .iter()
            .any(|k| !s["runtime"]["watch"]["legs"][k]["error"].is_null())
    {
        return Err(invalid());
    }
    inner(s, id, rev, at)
}
fn outer(s: &Value, a: &Value, rev: u64, at: u64) -> Result<VerifiedEvent, JsValue> {
    let e = inner(s, &a["action_id"], rev, at)?;
    let o = event(&a["outer_json"], at)?;
    let c = parse(text(&s["private_material"]["signed_context_json"])?)?;
    let actor = &s["private_material"]["local_author_pubkey"];
    let peer = if c["order"]["author_pubkey"] == *actor {
        &c["take"]
    } else if c["take"]["author_pubkey"] == *actor {
        &c["order"]
    } else {
        return Err(invalid());
    };
    let contact = &peer["payload"]["contact"];
    let v = o.value();
    if o.kind() != "PRIVATE"
        || v["author_pubkey"] != *actor
        || v["network_context"] != e.value()["network_context"]
        || v["nonce"] != a["request_id"]
        || v["created_at"] != e.value()["created_at"]
        || v["expires_at"] != e.value()["expires_at"]
        || v["payload"]["recipient_mailbox"] != contact["recipient_mailbox"]
        || v["payload"]["recipient_key_id"] != contact["recipient_key_id"]
    {
        return Err(invalid());
    }
    Ok(o)
}
pub(super) fn history(s: &Value, rev: u64, ep: u64) -> Result<BTreeSet<String>, JsValue> {
    if ["receipt_send_attempts", "receipt_send_deliveries"]
        .iter()
        .any(|k| s["runtime"].get(k).is_some())
    {
        return Err(invalid());
    }
    let attempts = entries(s, "receipt_send_attempts", 128)?;
    let deliveries = entries(s, "receipt_send_deliveries", 1024)?;
    let mut ids = BTreeSet::new();
    let mut previous = 0;
    let mut last_ep = 0;
    let mut last_at = 0;
    for a in attempts {
        fields(
            a,
            &[
                "format",
                "action_id",
                "request_id",
                "relay_urls",
                "outer_json",
                "started_at_utc",
                "prepared_at_utc",
                "source_revision",
                "source_epoch",
            ],
        )?;
        let r = counter(&a["source_revision"])?;
        let e = counter(&a["source_epoch"])?;
        let at = number(&a["prepared_at_utc"])?;
        if a["format"] != "purity-browser-receipt-send-attempt-v1"
            || r <= previous
            || r >= rev
            || e < last_ep
            || e > ep
            || at < last_at
            || number(&a["started_at_utc"])? > at
            || !ids.insert(text(&a["request_id"])?.to_owned())
        {
            return Err(invalid());
        }
        hash(&a["request_id"])?;
        urls(&a["relay_urls"])?;
        outer(s, a, r, at)?;
        previous = r;
        last_ep = e;
        last_at = at;
    }
    let mut seen = BTreeSet::new();
    let mut accepted = BTreeSet::new();
    let mut prev_rev = 0;
    let mut prev_at = 0;
    let mut prev_ep = 0;
    for d in deliveries {
        fields(
            d,
            &[
                "format",
                "action_id",
                "request_id",
                "relay_url",
                "status",
                "code",
                "ack_json",
                "observed_at_utc",
                "source_revision",
                "source_epoch",
            ],
        )?;
        let a = attempts
            .iter()
            .find(|a| a["request_id"] == d["request_id"])
            .ok_or_else(invalid)?;
        let r = counter(&d["source_revision"])?;
        let e = counter(&d["source_epoch"])?;
        let at = number(&d["observed_at_utc"])?;
        ascii(&d["code"], 64)?;
        if d["format"] != "purity-browser-receipt-send-delivery-v1"
            || d["action_id"] != a["action_id"]
            || r <= number(&a["source_revision"])?
            || r <= prev_rev
            || r >= rev
            || e != number(&a["source_epoch"])?
            || e < prev_ep
            || e > ep
            || at < number(&a["prepared_at_utc"])?
            || at < prev_at
            || !urls(&a["relay_urls"])?.iter().any(|u| d["relay_url"] == *u)
            || !seen.insert((
                text(&d["request_id"])?.to_owned(),
                text(&d["relay_url"])?.to_owned(),
            ))
        {
            return Err(invalid());
        }
        let status = text(&d["status"])?;
        if status == "unknown" {
            if !d["ack_json"].is_null() || d["code"] != "TransportUnknown" {
                return Err(invalid());
            }
        } else if matches!(status, "accepted" | "rejected") {
            let ack = parse(&crate::validate_relay_control(text(&d["ack_json"])?)?)?;
            let o = parse(text(&a["outer_json"])?)?;
            if ack["type"] != "ACK"
                || ack["request_id"] != a["request_id"]
                || ack["event_id"] != o["event_id"]
                || ack["code"] != d["code"]
                || ack["accepted"] != (status == "accepted")
            {
                return Err(invalid());
            }
            if status == "accepted" {
                inner(s, &d["action_id"], r, at)?;
                accepted.insert(text(&d["action_id"])?.to_owned());
            }
        } else {
            return Err(invalid());
        }
        prev_rev = r;
        prev_ep = e;
        prev_at = at;
    }
    Ok(accepted)
}
#[wasm_bindgen]
pub fn validate_browser_receipt_send_permission(
    snapshot: &str,
    revision: &str,
    epoch: &str,
    id: &str,
    now: &str,
) -> Result<String, JsValue> {
    crate::local_receipt::validate_browser_local_receipt_history(snapshot, revision, epoch)?;
    let s = parse(snapshot)?;
    let ev = gate(
        &s,
        &json!(id),
        crate::swap::integer(revision)?,
        crate::swap::integer(now)?,
    )?;
    let c = parse(text(&s["private_material"]["signed_context_json"])?)?;
    let peer = if ev.value()["author_pubkey"] == c["order"]["author_pubkey"] {
        &c["take"]
    } else {
        &c["order"]
    };
    Ok(json!({"format":"purity-browser-receipt-send-permission-v1","trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"action_id":id,"inner_event_json":String::from_utf8(purity_wire::canonical(ev.value()).map_err(|_|invalid())?).map_err(|_|invalid())?,"recipient_json":peer.to_string(),"journal_revision":revision,"writer_epoch":epoch,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}).to_string())
}
#[wasm_bindgen]
pub fn prepare_browser_receipt_send_attempt(
    snapshot: &str,
    revision: &str,
    epoch: &str,
    request: &str,
    now: &str,
) -> Result<String, JsValue> {
    let mut s = parse(snapshot)?;
    let req = parse(request)?;
    fields(
        &req,
        &["action_id", "relay_urls", "outer_json", "started_at_utc"],
    )?;
    validate_browser_receipt_send_permission(
        snapshot,
        revision,
        epoch,
        text(&req["action_id"])?,
        now,
    )?;
    let a = s["outbox"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .find(|v| v["action_id"] == req["action_id"])
        .ok_or_else(invalid)?;
    if a["acknowledged"] != false {
        return Err(invalid());
    }
    let o = event(&req["outer_json"], crate::swap::integer(now)?)?;
    let record = json!({"format":"purity-browser-receipt-send-attempt-v1","action_id":req["action_id"],"request_id":o.value()["nonce"],"relay_urls":req["relay_urls"],"outer_json":req["outer_json"],"started_at_utc":req["started_at_utc"],"prepared_at_utc":now,"source_revision":revision,"source_epoch":epoch});
    let mut list = entries(&s, "receipt_send_attempts", 128)?.to_vec();
    if list.len() >= 128 {
        return Err(invalid());
    }
    list.push(record);
    s["private_material"]["receipt_send_attempts"] = json!(list);
    crate::local_receipt::validate_browser_local_receipt_history(
        &s.to_string(),
        &counter(&json!(revision))?
            .checked_add(1)
            .ok_or_else(invalid)?
            .to_string(),
        epoch,
    )?;
    Ok(s.to_string())
}
#[wasm_bindgen]
pub fn prepare_browser_receipt_send_delivery(
    snapshot: &str,
    revision: &str,
    epoch: &str,
    request: &str,
    now: &str,
) -> Result<String, JsValue> {
    crate::local_receipt::validate_browser_local_receipt_history(snapshot, revision, epoch)?;
    let mut s = parse(snapshot)?;
    let req = parse(request)?;
    fields(
        &req,
        &[
            "action_id",
            "request_id",
            "relay_url",
            "status",
            "code",
            "ack_json",
        ],
    )?;
    let mut list = entries(&s, "receipt_send_deliveries", 1024)?.to_vec();
    if let Some(old) = list
        .iter()
        .find(|d| d["request_id"] == req["request_id"] && d["relay_url"] == req["relay_url"])
    {
        if ["action_id", "status", "code", "ack_json"]
            .iter()
            .any(|k| old[k] != req[k])
        {
            return Err(invalid());
        }
        return Ok(s.to_string());
    }
    if list.len() >= 1024 {
        return Err(invalid());
    }
    if req["status"] == "accepted" {
        validate_browser_receipt_send_permission(
            snapshot,
            revision,
            epoch,
            text(&req["action_id"])?,
            now,
        )?;
    }
    list.push(json!({"format":"purity-browser-receipt-send-delivery-v1","action_id":req["action_id"],"request_id":req["request_id"],"relay_url":req["relay_url"],"status":req["status"],"code":req["code"],"ack_json":req["ack_json"],"observed_at_utc":now,"source_revision":revision,"source_epoch":epoch}));
    s["private_material"]["receipt_send_deliveries"] = json!(list);
    if req["status"] == "accepted" {
        let a = s["outbox"]
            .as_array_mut()
            .ok_or_else(invalid)?
            .iter_mut()
            .find(|v| v["action_id"] == req["action_id"])
            .ok_or_else(invalid)?;
        a["acknowledged"] = true.into();
    }
    crate::local_receipt::validate_browser_local_receipt_history(
        &s.to_string(),
        &counter(&json!(revision))?
            .checked_add(1)
            .ok_or_else(invalid)?
            .to_string(),
        epoch,
    )?;
    Ok(s.to_string())
}
