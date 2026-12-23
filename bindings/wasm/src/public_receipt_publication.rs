use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    local_receipt::{active, canonical, event, parse, text},
    recovery_authorization::{counter, fields, hash, number},
    settlement::BrowserSettlementReview,
};
use purity_wire::VerifiedEvent;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser public receipt publication")
}
fn list<'a>(s: &'a Value, key: &str, max: usize) -> Result<&'a [Value], JsValue> {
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
fn latest(s: &Value, rev: u64, at: u64) -> Result<VerifiedEvent, JsValue> {
    let r = list(s, "local_public_receipts", 32)?
        .iter()
        .rev()
        .find(|r| number(&r["source_revision"]).is_ok_and(|v| v < rev))
        .ok_or_else(invalid)?;
    event(text(&r["event_json"])?, at)
}
pub(super) fn history(s: &Value, rev: u64, ep: u64) -> Result<(), JsValue> {
    if s["runtime"].get("public_receipt_publications").is_some() {
        return Err(invalid());
    }
    let accepted = crate::public_receipt_transport::history(s, rev, ep)?;
    let rows = list(s, "public_receipt_publications", 32)?;
    let mut ids = BTreeSet::new();
    let mut prev_rev = 0;
    let mut prev_at = 0;
    let mut prev_ep = 0;
    for r in rows {
        fields(
            r,
            &[
                "format",
                "event_id",
                "authorized_at_utc",
                "first_tip",
                "second_tip",
                "state_digest",
                "source_digest",
                "source_revision",
                "source_epoch",
            ],
        )?;
        let sr = counter(&r["source_revision"])?;
        let se = counter(&r["source_epoch"])?;
        let at = number(&r["authorized_at_utc"])?;
        for k in [
            "event_id",
            "first_tip",
            "second_tip",
            "state_digest",
            "source_digest",
        ] {
            hash(&r[k])?;
        }
        if r["format"] != "purity-browser-public-receipt-publication-v1"
            || sr <= prev_rev
            || sr >= rev
            || se < prev_ep
            || se > ep
            || at < prev_at
            || !ids.insert(text(&r["event_id"])?.to_owned())
        {
            return Err(invalid());
        }
        let ev = latest(s, sr, at)?;
        if ev.id() != text(&r["event_id"])? {
            return Err(invalid());
        }
        let own = list(s, "local_public_receipts", 32)?
            .iter()
            .find(|p| {
                parse(text(&p["event_json"]).unwrap_or(""))
                    .is_ok_and(|v| v["event_id"] == r["event_id"])
            })
            .ok_or_else(invalid)?;
        if number(&own["source_epoch"])? > se || number(&own["consented_at_utc"])? > at {
            return Err(invalid());
        }
        let actions = s["outbox"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .filter(|a| a["action_id"] == r["event_id"])
            .collect::<Vec<_>>();
        if actions.len() != 1 {
            return Err(invalid());
        }
        let a = actions[0];
        fields(a, &["action_id", "kind", "payload", "acknowledged"])?;
        if a["kind"] != "TRADE_RECEIPT"
            || a["payload"] != json!({"type":"TRADE_RECEIPT","event":ev.value()})
            || a["acknowledged"] != accepted.contains(text(&r["event_id"])?)
        {
            return Err(invalid());
        }
        prev_rev = sr;
        prev_ep = se;
        prev_at = at;
    }
    if s["outbox"].as_array().ok_or_else(invalid)?.iter().any(|a| {
        a["kind"] == "TRADE_RECEIPT" && !ids.contains(a["action_id"].as_str().unwrap_or(""))
    }) {
        return Err(invalid());
    }
    Ok(())
}
#[wasm_bindgen]
pub fn validate_browser_public_receipt_publication_history(
    raw: &str,
    revision: &str,
    epoch: &str,
) -> Result<String, JsValue> {
    validate_history(HistoryInput::Raw(raw), revision, epoch)?.finish(invalid)
}
pub(super) fn validate_history<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
) -> Result<HistorySummary<'a>, JsValue> {
    let parsed = input.read(parse)?;
    let s = parsed.as_ref();
    crate::public_receipt_signature::validate_history(HistoryInput::Parsed(s), revision, epoch)?;
    let summary = json!({"format":"purity-browser-native-public-receipt-publication-history-v1","trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"local_author_pubkey":s["private_material"]["local_author_pubkey"],"role":s["state"]["role"],"journal_revision":revision,"writer_epoch":epoch,"publication_count":list(s,"public_receipt_publications",32)?.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPublicReceiptPublicationHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
#[wasm_bindgen]
impl BrowserSettlementReview {
    pub fn public_receipt_publication_request(
        &self,
        snapshot: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let s = parse(snapshot)?;
        let p = parse(&self.prepare_receipt_body(now)?)?;
        active(&s, &p)?;
        validate_history(
            HistoryInput::Parsed(&s),
            text(&p["journal_revision"])?,
            text(&p["writer_epoch"])?,
        )?;
        let ev = latest(
            &s,
            number(&p["journal_revision"])?,
            crate::swap::integer(now)?,
        )?;
        if ev.value()["payload"]
            != json!({"receipt_id":p["receipt_id"],"receipt_body":p["receipt_body"]})
        {
            return Err(invalid());
        }
        let old = list(&s, "public_receipt_publications", 32)?
            .iter()
            .find(|r| r["event_id"] == ev.id());
        if old.is_none() && list(&s, "public_receipt_publications", 32)?.len() >= 32 {
            return Err(invalid());
        }
        Ok(json!({"format":"purity-browser-public-receipt-publication-request-v1","proof":p,"event_json":canonical(ev.value())?,"reused":old.is_some()}).to_string())
    }
    pub fn prepare_public_receipt_publication(
        &self,
        snapshot: &str,
        request: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let req = parse(request)?;
        fields(&req, &["format", "proof", "event_json", "reused"])?;
        let mut current = parse(&self.public_receipt_publication_request(snapshot, now)?)?;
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
        if current != req {
            return Err(invalid());
        }
        let mut s = parse(snapshot)?;
        if req["reused"] == true {
            return Ok(s.to_string());
        }
        let ev = event(text(&req["event_json"])?, at)?;
        let p = &req["proof"];
        let mut rows = list(&s, "public_receipt_publications", 32)?.to_vec();
        rows.push(json!({"format":"purity-browser-public-receipt-publication-v1","event_id":ev.id(),"authorized_at_utc":now,"first_tip":p["first_tip"],"second_tip":p["second_tip"],"state_digest":p["state_digest"],"source_digest":p["source_digest"],"source_revision":p["journal_revision"],"source_epoch":p["writer_epoch"]}));
        s["private_material"]["public_receipt_publications"] = json!(rows);
        s["outbox"].as_array_mut().ok_or_else(invalid)?.push(json!({"action_id":ev.id(),"kind":"TRADE_RECEIPT","payload":{"type":"TRADE_RECEIPT","event":ev.value()},"acknowledged":false}));
        validate_history(
            HistoryInput::Raw(&s.to_string()),
            &number(&p["journal_revision"])?
                .checked_add(1)
                .ok_or_else(invalid)?
                .to_string(),
            text(&p["writer_epoch"])?,
        )?;
        Ok(s.to_string())
    }
    pub fn public_receipt_dispatch_request(
        &self,
        snapshot: &str,
        id: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let mut req = parse(&self.public_receipt_publication_request(snapshot, now)?)?;
        let s = parse(snapshot)?;
        let ev = event(text(&req["event_json"])?, crate::swap::integer(now)?)?;
        let a = s["outbox"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .find(|a| a["action_id"] == id)
            .ok_or_else(invalid)?;
        if req["reused"] != true
            || ev.id() != id
            || a["acknowledged"] != false
            || list(&s, "public_receipt_publications", 32)?
                .last()
                .is_none_or(|r| r["event_id"] != id)
        {
            return Err(invalid());
        }
        req["format"] = "purity-browser-public-receipt-dispatch-request-v1".into();
        req["action_id"] = id.into();
        for k in [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ] {
            req[k] = false.into();
        }
        Ok(req.to_string())
    }
}
