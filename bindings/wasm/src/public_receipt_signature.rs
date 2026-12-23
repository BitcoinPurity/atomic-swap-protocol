use crate::history_input::{HistoryInput, HistorySummary, VerifiedBaseHistory};
use crate::{
    local_receipt::{active, canonical, event, parse, text, verify_request},
    recovery_authorization::{counter, fields, hash, number},
    settlement::BrowserSettlementReview,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser public receipt privacy signature")
}
fn latest_peer(s: &Value, rev: u64) -> Result<&Value, JsValue> {
    s["private_material"]["peer_receipt_proposals"]
        .as_array()
        .and_then(|a| {
            a.iter()
                .rev()
                .find(|p| number(&p["source_revision"]).is_ok_and(|r| r < rev))
        })
        .ok_or_else(invalid)
}
fn peer(s: &Value, p: &Value, at: u64) -> Result<Value, JsValue> {
    peer_with_agreements(s, p, at, None)
}
fn peer_with_agreements(
    s: &Value,
    p: &Value,
    at: u64,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<Value, JsValue> {
    if number(&p["received_at_utc"])? > at {
        return Err(invalid());
    }
    let e = event(text(&p["inner_event_json"])?, at)?;
    crate::receipt_intake::proposal_with_agreements(
        text(&s["private_material"]["signed_context_json"])?,
        text(&s["private_material"]["local_author_pubkey"])?,
        text(&s["runtime"]["local_ready_json"])?,
        &e,
        at,
        false,
        agreements,
    )?;
    Ok(e.value().clone())
}
#[wasm_bindgen]
impl BrowserSettlementReview {
    pub fn public_receipt_signature_request(
        &self,
        snapshot: &str,
        nonce: &str,
        lifetime: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let s = parse(snapshot)?;
        let mut req = parse(&self.local_receipt_proposal_request(snapshot, nonce, lifetime, now)?)?;
        let p = req["proof"].clone();
        active(&s, &p)?;
        validate_history(
            HistoryInput::Parsed(&s),
            text(&p["journal_revision"])?,
            text(&p["writer_epoch"])?,
        )?;
        let records = s["private_material"]
            .get("local_public_receipts")
            .and_then(Value::as_array);
        if let Some(old) = records.and_then(|a| a.last()).filter(|r| {
            parse(r["event_json"].as_str().unwrap_or(""))
                .is_ok_and(|v| v["payload"]["receipt_id"] == p["receipt_id"])
        }) {
            return Ok(json!({"format":"purity-browser-public-receipt-signature-request-v1","proof":p,"reused":true,"record":old}).to_string());
        }
        if records.is_some_and(|r| r.len() >= 32) {
            return Err(invalid());
        }
        let peer = peer(
            &s,
            latest_peer(&s, number(&p["journal_revision"])?)?,
            crate::swap::integer(now)?,
        )?;
        if peer["payload"]["receipt_id"] != p["receipt_id"]
            || peer["payload"]["receipt_body"] != p["receipt_body"]
        {
            return Err(invalid());
        }
        req["format"] = "purity-browser-public-receipt-signature-request-v1".into();
        req["reused"] = false.into();
        req["peer_proposal_id"] = peer["event_id"].clone();
        req["unsigned_event"]["protocol"] = "purity-order".into();
        req["unsigned_event"]["message_type"] = "TRADE_RECEIPT".into();
        req["unsigned_event"]["payload"] =
            json!({"receipt_id":p["receipt_id"],"receipt_body":p["receipt_body"]});
        Ok(req.to_string())
    }
    pub fn verify_public_receipt_signature(
        &self,
        snapshot: &str,
        request: &str,
        raw: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let req = parse(request)?;
        if req["reused"] != false {
            return Err(invalid());
        }
        let u = &req["unsigned_event"];
        let life = number(&u["expires_at"])?
            .checked_sub(number(&u["created_at"])?)
            .ok_or_else(invalid)?;
        let current = parse(&self.public_receipt_signature_request(
            snapshot,
            text(&u["nonce"])?,
            &life.to_string(),
            now,
        )?)?;
        if current["reused"] != false {
            return Err(invalid());
        }
        let ev = verify_request(&req, current, raw, crate::swap::integer(now)?)?;
        let p = &req["proof"];
        Ok(json!({"format":"purity-browser-public-receipt-signature-v1","event_json":canonical(ev.value())?,"consented_at_utc":u["created_at"],"peer_proposal_id":req["peer_proposal_id"],"first_tip":p["first_tip"],"second_tip":p["second_tip"],"state_digest":p["state_digest"],"source_digest":p["source_digest"],"source_revision":p["journal_revision"],"source_epoch":p["writer_epoch"]}).to_string())
    }
}
#[wasm_bindgen]
pub fn validate_browser_public_receipt_signature_history(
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
    validate_with_base(input, revision, epoch, None)
}
pub(super) fn validate_with_base<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
    base: Option<&VerifiedBaseHistory<'_>>,
) -> Result<HistorySummary<'a>, JsValue> {
    let local_agreements = crate::transactions::AgreementScope::new();
    let agreements = base
        .and_then(|verified| verified.agreements())
        .unwrap_or(&local_agreements);
    validate_with_agreements(input, revision, epoch, base, Some(agreements))
}
pub(super) fn validate_with_agreements<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
    base: Option<&VerifiedBaseHistory<'_>>,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<HistorySummary<'a>, JsValue> {
    let parsed = input.read(parse)?;
    let s = parsed.as_ref();
    if base.is_some_and(|verified| !verified.matches(s, revision, epoch)) {
        return Err(invalid());
    }
    let rev = counter(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    if s["runtime"].get("local_public_receipts").is_some() {
        return Err(invalid());
    }
    let mut count = 0;
    let mut ids = BTreeSet::new();
    let mut prev_rev = 0;
    let mut prev_at = 0;
    let mut prev_ep = 0;
    if let Some(records) = s["private_material"].get("local_public_receipts") {
        let records = records.as_array().ok_or_else(invalid)?;
        if records.is_empty() || records.len() > 32 {
            return Err(invalid());
        }
        crate::receipt_intake::validate_with_agreements(
            HistoryInput::Parsed(s),
            revision,
            epoch,
            base,
            agreements,
        )?;
        for r in records {
            fields(
                r,
                &[
                    "format",
                    "event_json",
                    "consented_at_utc",
                    "peer_proposal_id",
                    "first_tip",
                    "second_tip",
                    "state_digest",
                    "source_digest",
                    "source_revision",
                    "source_epoch",
                ],
            )?;
            let at = number(&r["consented_at_utc"])?;
            let sr = counter(&r["source_revision"])?;
            let se = counter(&r["source_epoch"])?;
            for k in [
                "peer_proposal_id",
                "first_tip",
                "second_tip",
                "state_digest",
                "source_digest",
            ] {
                hash(&r[k])?;
            }
            if r["format"] != "purity-browser-public-receipt-signature-v1"
                || sr <= prev_rev
                || sr >= rev
                || se < prev_ep
                || se > ep
                || at < prev_at
            {
                return Err(invalid());
            }
            let ev = event(text(&r["event_json"])?, at)?;
            crate::receipt_intake::claim_with_agreements(
                text(&s["private_material"]["signed_context_json"])?,
                text(&s["private_material"]["local_author_pubkey"])?,
                text(&s["runtime"]["local_ready_json"])?,
                &ev,
                at,
                true,
                true,
                agreements,
            )?;
            let retained = latest_peer(s, sr)?;
            let other = peer_with_agreements(s, retained, at, agreements)?;
            if number(&retained["source_epoch"])? > se
                || other["event_id"] != r["peer_proposal_id"]
                || ev.value()["created_at"] != r["consented_at_utc"]
                || canonical(ev.value())? != text(&r["event_json"])?
                || ev.value()["payload"]
                    != json!({"receipt_id":other["payload"]["receipt_id"],"receipt_body":other["payload"]["receipt_body"]})
                || number(&ev.value()["expires_at"])?
                    .checked_sub(at)
                    .is_none_or(|life| !(1..=3600).contains(&life))
                || !ids.insert(ev.id().to_owned())
            {
                return Err(invalid());
            }
            prev_rev = sr;
            prev_ep = se;
            prev_at = at;
            count += 1;
        }
    }
    crate::peer_public_receipt::validate_with_agreements(
        HistoryInput::Parsed(s),
        revision,
        epoch,
        base,
        agreements,
    )?;
    crate::public_receipt_publication::history(s, rev, ep)?;
    let summary = json!({"format":"purity-browser-native-public-receipt-signature-history-v1","trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"local_author_pubkey":s["private_material"]["local_author_pubkey"],"role":s["state"]["role"],"journal_revision":revision,"writer_epoch":epoch,"signature_count":count.to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPublicReceiptSignatureHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
