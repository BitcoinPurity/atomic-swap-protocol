use crate::history_input::HistoryInput;
use crate::{
    local_receipt::{event, parse, text},
    recovery_authorization::{counter, fields, hash, number},
    settlement::BrowserSettlementReview,
};
use purity_wire::VerifiedEvent;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser public receipt transport")
}
fn list<'a>(s: &'a Value, k: &str) -> Result<&'a [Value], JsValue> {
    match s["private_material"].get(k) {
        None => Ok(&[]),
        Some(v) => {
            let a = v.as_array().ok_or_else(invalid)?;
            if a.is_empty() || a.len() > 128 {
                return Err(invalid());
            }
            Ok(a)
        }
    }
}
fn urls(v: &Value) -> Result<Vec<String>, JsValue> {
    let a = v.as_array().ok_or_else(invalid)?;
    if a.is_empty() || a.len() > 4 {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for u in a {
        crate::private_history::source(
            &json!({"relay_url":u,"subscription_id":"public","cursor":"public"}),
        )?;
        let s = text(u)?.to_owned();
        if !seen.insert(s.clone()) {
            return Err(invalid());
        }
        result.push(s);
    }
    Ok(result)
}
fn proof(p: &Value, ev: &VerifiedEvent, rev: u64, ep: u64, at: u64) -> Result<(), JsValue> {
    fields(
        p,
        &[
            "format",
            "receipt_body",
            "receipt_id",
            "network_context",
            "local_author_pubkey",
            "journal_revision",
            "writer_epoch",
            "state_digest",
            "source_digest",
            "first_tip",
            "second_tip",
            "checked_at_utc",
            "expires_at_utc",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ],
    )?;
    if p["format"] != "purity-browser-current-receipt-proof-v1"
        || p["receipt_body"] != ev.value()["payload"]["receipt_body"]
        || p["receipt_id"] != ev.value()["payload"]["receipt_id"]
        || p["local_author_pubkey"] != ev.value()["author_pubkey"]
        || p["network_context"] != ev.value()["network_context"]
        || counter(&p["journal_revision"])? != rev
        || counter(&p["writer_epoch"])? != ep
        || number(&p["checked_at_utc"])? > at
        || at > number(&p["expires_at_utc"])?
    {
        return Err(invalid());
    }
    for k in ["state_digest", "source_digest", "first_tip", "second_tip"] {
        hash(&p[k])?;
    }
    for k in [
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
        "recovery_reactivated",
        "inventory_release_authorized",
        "receipt_authorized",
    ] {
        if p[k] != false {
            return Err(invalid());
        }
    }
    Ok(())
}
fn saved(s: &Value, id: &Value, rev: u64, at: u64) -> Result<VerifiedEvent, JsValue> {
    let own = s["private_material"]["local_public_receipts"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .rev()
        .find(|r| number(&r["source_revision"]).is_ok_and(|v| v < rev))
        .ok_or_else(invalid)?;
    let ev = event(text(&own["event_json"])?, at)?;
    if *id != ev.id() {
        return Err(invalid());
    }
    let row = s["private_material"]["public_receipt_publications"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .rev()
        .find(|r| number(&r["source_revision"]).is_ok_and(|v| v < rev))
        .ok_or_else(invalid)?;
    if row["event_id"] != *id {
        return Err(invalid());
    }
    Ok(ev)
}
pub(super) fn history(s: &Value, rev: u64, ep: u64) -> Result<BTreeSet<String>, JsValue> {
    for k in [
        "public_receipt_send_attempts",
        "public_receipt_send_outcomes",
    ] {
        if s["runtime"].get(k).is_some() {
            return Err(invalid());
        }
    }
    let attempts = list(s, "public_receipt_send_attempts")?;
    let outcomes = list(s, "public_receipt_send_outcomes")?;
    let mut ids = BTreeSet::new();
    let mut pr = 0;
    let mut pe = 0;
    let mut pt = 0;
    for a in attempts {
        fields(
            a,
            &[
                "format",
                "action_id",
                "request_id",
                "relay_urls",
                "event_json",
                "proof",
                "started_at_utc",
                "prepared_at_utc",
                "source_revision",
                "source_epoch",
            ],
        )?;
        let r = counter(&a["source_revision"])?;
        let e = counter(&a["source_epoch"])?;
        let at = number(&a["prepared_at_utc"])?;
        if a["format"] != "purity-browser-public-receipt-send-attempt-v1"
            || r <= pr
            || r >= rev
            || e < pe
            || e > ep
            || at < pt
            || number(&a["started_at_utc"])? > at
            || !ids.insert(text(&a["request_id"])?.to_owned())
        {
            return Err(invalid());
        }
        hash(&a["request_id"])?;
        urls(&a["relay_urls"])?;
        let ev = saved(s, &a["action_id"], r, at)?;
        if crate::local_receipt::canonical(ev.value())? != text(&a["event_json"])? {
            return Err(invalid());
        }
        proof(&a["proof"], &ev, r, e, at)?;
        pr = r;
        pe = e;
        pt = at;
    }
    let mut seen = BTreeSet::new();
    let mut accepted = BTreeSet::new();
    pr = 0;
    pe = 0;
    pt = 0;
    for d in outcomes {
        fields(
            d,
            &[
                "format",
                "action_id",
                "request_id",
                "results",
                "completed",
                "proof",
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
        let complete = d["completed"].as_bool().ok_or_else(invalid)?;
        let endpoints = urls(&a["relay_urls"])?;
        let results = d["results"].as_array().ok_or_else(invalid)?;
        if d["format"] != "purity-browser-public-receipt-send-outcome-v1"
            || d["action_id"] != a["action_id"]
            || r <= number(&a["source_revision"])?
            || r <= pr
            || r >= rev
            || e != number(&a["source_epoch"])?
            || e < pe
            || e > ep
            || at < number(&a["prepared_at_utc"])?
            || at < pt
            || results.len() > endpoints.len()
            || complete && results.len() != endpoints.len()
            || !seen.insert(text(&d["request_id"])?.to_owned())
        {
            return Err(invalid());
        }
        let ev = event(text(&a["event_json"])?, number(&a["prepared_at_utc"])?)?;
        let mut any = false;
        for (i, result) in results.iter().enumerate() {
            fields(result, &["relay_url", "status", "code", "ack_json"])?;
            if result["relay_url"] != endpoints[i] {
                return Err(invalid());
            }
            match text(&result["status"])? {
                "unknown" => {
                    if result["code"] != "TransportUnknown" || !result["ack_json"].is_null() {
                        return Err(invalid());
                    }
                }
                status @ ("accepted" | "rejected") => {
                    let ack = parse(&crate::validate_relay_control(text(&result["ack_json"])?)?)?;
                    if ack["type"] != "ACK"
                        || ack["request_id"] != a["request_id"]
                        || ack["event_id"] != ev.id()
                        || ack["accepted"] != (status == "accepted")
                        || ack["code"] != result["code"]
                    {
                        return Err(invalid());
                    }
                    any |= status == "accepted";
                }
                _ => return Err(invalid()),
            }
        }
        if complete {
            let current = saved(s, &d["action_id"], r, at)?;
            proof(&d["proof"], &current, r, e, at)?;
            if any {
                accepted.insert(text(&d["action_id"])?.to_owned());
                if attempts.iter().any(|later| {
                    later["action_id"] == d["action_id"]
                        && number(&later["source_revision"]).is_ok_and(|sr| sr >= r)
                }) {
                    return Err(invalid());
                }
            }
        } else if !d["proof"].is_null() {
            return Err(invalid());
        }
        pr = r;
        pe = e;
        pt = at;
    }
    Ok(accepted)
}
fn outcome(
    s: &Value,
    revision: &str,
    epoch: &str,
    req: &Value,
    now: &str,
) -> Result<Value, JsValue> {
    fields(
        req,
        &[
            "action_id",
            "request_id",
            "results",
            "completed",
            "dispatch",
        ],
    )?;
    let complete = req["completed"].as_bool().ok_or_else(invalid)?;
    let a = list(s, "public_receipt_send_attempts")?
        .iter()
        .find(|a| a["request_id"] == req["request_id"] && a["action_id"] == req["action_id"])
        .ok_or_else(invalid)?;
    if a["source_epoch"] != epoch
        || list(s, "public_receipt_send_outcomes")?.len() >= 128
        || list(s, "public_receipt_send_outcomes")?
            .iter()
            .any(|o| o["request_id"] == req["request_id"])
    {
        return Err(invalid());
    }
    let mut next = s.clone();
    let mut rows = list(s, "public_receipt_send_outcomes")?.to_vec();
    rows.push(json!({"format":"purity-browser-public-receipt-send-outcome-v1","action_id":req["action_id"],"request_id":req["request_id"],"results":req["results"],"completed":complete,"proof":if complete{req["dispatch"]["proof"].clone()}else{Value::Null},"observed_at_utc":now,"source_revision":revision,"source_epoch":epoch}));
    next["private_material"]["public_receipt_send_outcomes"] = json!(rows);
    if complete
        && req["results"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .any(|r| r["status"] == "accepted")
    {
        let action = next["outbox"]
            .as_array_mut()
            .ok_or_else(invalid)?
            .iter_mut()
            .find(|a| a["action_id"] == req["action_id"])
            .ok_or_else(invalid)?;
        if action["acknowledged"] != false {
            return Err(invalid());
        }
        action["acknowledged"] = true.into();
    }
    crate::public_receipt_publication::validate_history(
        HistoryInput::Raw(&next.to_string()),
        &counter(&json!(revision))?
            .checked_add(1)
            .ok_or_else(invalid)?
            .to_string(),
        epoch,
    )?;
    Ok(next)
}
#[wasm_bindgen]
pub fn prepare_browser_public_receipt_interrupted_outcome(
    snapshot: &str,
    revision: &str,
    epoch: &str,
    request: &str,
    now: &str,
) -> Result<String, JsValue> {
    crate::public_receipt_publication::validate_history(
        HistoryInput::Raw(snapshot),
        revision,
        epoch,
    )?;
    let s = parse(snapshot)?;
    let req = parse(request)?;
    if req["completed"] != false || !req["dispatch"].is_null() {
        return Err(invalid());
    }
    Ok(outcome(&s, revision, epoch, &req, now)?.to_string())
}
impl BrowserSettlementReview {
    fn checked_public_dispatch(
        &self,
        snapshot: &str,
        req: &Value,
        now: &str,
    ) -> Result<Value, JsValue> {
        let mut current = parse(&self.public_receipt_dispatch_request(
            snapshot,
            text(&req["action_id"])?,
            now,
        )?)?;
        let at = crate::swap::integer(now)?;
        if number(&req["proof"]["checked_at_utc"])? > at
            || at > number(&req["proof"]["expires_at_utc"])?
            || number(&req["proof"]["expires_at_utc"])?
                > number(&current["proof"]["expires_at_utc"])?
        {
            return Err(invalid());
        }
        current["proof"]["checked_at_utc"] = req["proof"]["checked_at_utc"].clone();
        current["proof"]["expires_at_utc"] = req["proof"]["expires_at_utc"].clone();
        if current != *req {
            return Err(invalid());
        }
        Ok(current)
    }
}
#[wasm_bindgen]
impl BrowserSettlementReview {
    pub fn prepare_public_receipt_send_attempt(
        &self,
        snapshot: &str,
        request: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let req = parse(request)?;
        fields(
            &req,
            &["dispatch", "request_id", "relay_urls", "started_at_utc"],
        )?;
        let dispatch = self.checked_public_dispatch(snapshot, &req["dispatch"], now)?;
        let p = &dispatch["proof"];
        let mut s = parse(snapshot)?;
        let mut rows = list(&s, "public_receipt_send_attempts")?.to_vec();
        if rows.len() >= 128 {
            return Err(invalid());
        }
        rows.push(json!({"format":"purity-browser-public-receipt-send-attempt-v1","action_id":dispatch["action_id"],"request_id":req["request_id"],"relay_urls":req["relay_urls"],"event_json":dispatch["event_json"],"proof":p,"started_at_utc":req["started_at_utc"],"prepared_at_utc":now,"source_revision":p["journal_revision"],"source_epoch":p["writer_epoch"]}));
        s["private_material"]["public_receipt_send_attempts"] = json!(rows);
        crate::public_receipt_publication::validate_history(
            HistoryInput::Raw(&s.to_string()),
            &number(&p["journal_revision"])?
                .checked_add(1)
                .ok_or_else(invalid)?
                .to_string(),
            text(&p["writer_epoch"])?,
        )?;
        Ok(s.to_string())
    }
    pub fn prepare_public_receipt_send_outcome(
        &self,
        snapshot: &str,
        request: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let req = parse(request)?;
        if req["completed"] != true {
            return Err(invalid());
        }
        let dispatch = self.checked_public_dispatch(snapshot, &req["dispatch"], now)?;
        if req["action_id"] != dispatch["action_id"] {
            return Err(invalid());
        }
        let p = &dispatch["proof"];
        Ok(outcome(
            &parse(snapshot)?,
            text(&p["journal_revision"])?,
            text(&p["writer_epoch"])?,
            &req,
            now,
        )?
        .to_string())
    }
}
