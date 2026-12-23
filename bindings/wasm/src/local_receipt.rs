use crate::history_input::{HistoryInput, HistorySummary, VerifiedBaseHistory};
use crate::{
    recovery_authorization::{counter, fields, hash, number},
    settlement::BrowserSettlementReview,
};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser local receipt proposal")
}
pub(super) fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
pub(super) fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
pub(super) fn canonical(v: &Value) -> Result<String, JsValue> {
    String::from_utf8(purity_wire::canonical(v).map_err(|_| invalid())?).map_err(|_| invalid())
}
pub(super) fn event(raw: &str, at: u64) -> Result<VerifiedEvent, JsValue> {
    purity_wire::verify(
        raw.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())
}
fn digest(tag: &str, v: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, v).map_err(|_| invalid())
}
pub(super) fn active(s: &Value, p: &Value) -> Result<(), JsValue> {
    if s["state"]["recovery_only"] != false
        || s["state"]["ready_sent"] != true
        || s["state"]["peer_ready"] != true
        || s["state"]["watch_installed"] != true
        || s["runtime"]["watch"]["paused"] != false
        || s["runtime"]["watch_pause_causes"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
        || s["private_material"]["local_author_pubkey"] != p["local_author_pubkey"]
        || s["trade_id"] != p["receipt_body"]["trade_id"]
        || s["agreement_id"] != p["receipt_body"]["agreement_id"]
        || digest("Purity/LocalRecoveryState/v1", s)? != p["state_digest"]
    {
        return Err(invalid());
    }
    Ok(())
}
pub(super) fn verify_request(
    req: &Value,
    mut current: Value,
    raw: &str,
    at: u64,
) -> Result<VerifiedEvent, JsValue> {
    let u = &req["unsigned_event"];
    let issued = number(&u["created_at"])?;
    if issued > at {
        return Err(invalid());
    }
    fields(
        req,
        &current
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>(),
    )?;
    current["unsigned_event"]["created_at"] = u["created_at"].clone();
    current["unsigned_event"]["expires_at"] = u["expires_at"].clone();
    let proof = &req["proof"];
    fields(
        proof,
        &current["proof"]
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>(),
    )?;
    if number(&proof["checked_at_utc"])? > issued
        || issued > number(&proof["expires_at_utc"])?
        || at > number(&proof["expires_at_utc"])?
    {
        return Err(invalid());
    }
    current["proof"]["checked_at_utc"] = proof["checked_at_utc"].clone();
    current["proof"]["expires_at_utc"] = proof["expires_at_utc"].clone();
    if current != *req {
        return Err(invalid());
    }
    let ev = event(raw, at)?;
    let mut body = ev.value().clone();
    body.as_object_mut()
        .ok_or_else(invalid)?
        .remove("signature");
    body.as_object_mut().ok_or_else(invalid)?.remove("event_id");
    if body != *u {
        return Err(invalid());
    }
    Ok(ev)
}
#[wasm_bindgen]
impl BrowserSettlementReview {
    pub fn local_receipt_proposal_request(
        &self,
        snapshot: &str,
        nonce: &str,
        lifetime: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let s = parse(snapshot)?;
        let p = parse(&self.prepare_receipt_body(now)?)?;
        active(&s, &p)?;
        let at = crate::swap::integer(now)?;
        let life = crate::swap::integer(lifetime)?;
        hash(&json!(nonce))?;
        if !(1..=3600).contains(&life) {
            return Err(invalid());
        }
        let unsigned = json!({"protocol":"purity-swap","protocol_version":"1","message_type":"RECEIPT_PROPOSE","network_context":p["network_context"],"author_pubkey":p["local_author_pubkey"],"created_at":now,"expires_at":at.checked_add(life).ok_or_else(invalid)?.to_string(),"nonce":nonce,"extensions":[],"payload":{"trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"receipt_id":p["receipt_id"],"receipt_body":p["receipt_body"]}});
        Ok(json!({"format":"purity-browser-local-receipt-request-v1","proof":p,"unsigned_event":unsigned}).to_string())
    }
    pub fn verify_local_receipt_proposal(
        &self,
        snapshot: &str,
        request: &str,
        raw: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let req = parse(request)?;
        fields(&req, &["format", "proof", "unsigned_event"])?;
        let u = &req["unsigned_event"];
        let issued = number(&u["created_at"])?;
        let at = crate::swap::integer(now)?;
        if issued > at {
            return Err(invalid());
        }
        let life = number(&u["expires_at"])?
            .checked_sub(issued)
            .ok_or_else(invalid)?;
        let current = parse(&self.local_receipt_proposal_request(
            snapshot,
            text(&u["nonce"])?,
            &life.to_string(),
            now,
        )?)?;
        let ev = verify_request(&req, current, raw, at)?;
        let p = &req["proof"];
        Ok(json!({"format":"purity-browser-local-receipt-proposal-v1","event_json":canonical(ev.value())?,"approved_at_utc":u["created_at"],"first_tip":p["first_tip"],"second_tip":p["second_tip"],"state_digest":p["state_digest"],"source_digest":p["source_digest"],"source_revision":p["journal_revision"],"source_epoch":p["writer_epoch"]}).to_string())
    }
}
#[wasm_bindgen]
pub fn validate_browser_local_receipt_history(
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
    fields(
        s,
        &[
            "trade_id",
            "agreement_id",
            "state",
            "private_material",
            "runtime",
            "outbox",
        ],
    )?;
    let rev = counter(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    let private = s["private_material"].as_object().ok_or_else(invalid)?;
    let runtime = s["runtime"].as_object().ok_or_else(invalid)?;
    let outbox = s["outbox"].as_array().ok_or_else(invalid)?;
    if ep == 0 || runtime.contains_key("local_receipt_proposals") {
        return Err(invalid());
    }
    let acknowledgements = crate::receipt_transport::history(s, rev, ep)?;
    let list = private.get("local_receipt_proposals");
    let mut count = 0;
    let mut ids = BTreeSet::new();
    let mut last_rev = None;
    let mut last_epoch = 0;
    let mut last_at = 0;
    if let Some(list) = list {
        let list = list.as_array().ok_or_else(invalid)?;
        if list.is_empty() || list.len() > 32 {
            return Err(invalid());
        }
        if base.is_none() {
            crate::control_history::validate_with_agreements(
                HistoryInput::Parsed(s),
                revision,
                epoch,
                agreements,
            )?;
            crate::private_history::validate_with_agreements(
                HistoryInput::Parsed(s),
                revision,
                epoch,
                agreements,
            )?;
        }
        let context = text(&s["private_material"]["signed_context_json"])?;
        let actor = text(&s["private_material"]["local_author_pubkey"])?;
        let ready = text(&s["runtime"]["local_ready_json"])?;
        for record in list {
            fields(
                record,
                &[
                    "format",
                    "event_json",
                    "approved_at_utc",
                    "first_tip",
                    "second_tip",
                    "state_digest",
                    "source_digest",
                    "source_revision",
                    "source_epoch",
                ],
            )?;
            let at = number(&record["approved_at_utc"])?;
            let r = counter(&record["source_revision"])?;
            let e = counter(&record["source_epoch"])?;
            for k in ["first_tip", "second_tip", "state_digest", "source_digest"] {
                hash(&record[k])?;
            }
            if record["format"] != "purity-browser-local-receipt-proposal-v1"
                || r >= rev
                || last_rev.is_some_and(|old| r <= old)
                || e == 0
                || e < last_epoch
                || e > ep
                || at < last_at
            {
                return Err(invalid());
            }
            let ev = event(text(&record["event_json"])?, at)?;
            crate::receipt_intake::proposal_with_agreements(
                context, actor, ready, &ev, at, true, agreements,
            )?;
            if ev.value()["created_at"] != record["approved_at_utc"]
                || canonical(ev.value())? != text(&record["event_json"])?
                || number(&ev.value()["expires_at"])?
                    .checked_sub(at)
                    .is_none_or(|life| !(1..=3600).contains(&life))
                || !ids.insert(format!("{}:RECEIPT_PROPOSE", ev.id()))
            {
                return Err(invalid());
            }
            let actions = outbox
                .iter()
                .filter(|a| a["action_id"] == format!("{}:RECEIPT_PROPOSE", ev.id()))
                .collect::<Vec<_>>();
            if actions.len() != 1 {
                return Err(invalid());
            }
            let a = actions[0];
            fields(a, &["action_id", "kind", "payload", "acknowledged"])?;
            if a["kind"] != "RECEIPT_PROPOSE"
                || a["payload"] != json!({"inner_event_json":record["event_json"]})
                || a["acknowledged"] != acknowledgements.contains(text(&a["action_id"])?)
            {
                return Err(invalid());
            }
            last_rev = Some(r);
            last_epoch = e;
            last_at = at;
            count += 1;
        }
    }
    if outbox.iter().any(|a| {
        a["kind"] == "RECEIPT_PROPOSE" && !ids.contains(a["action_id"].as_str().unwrap_or(""))
    }) {
        return Err(invalid());
    }
    let summary = json!({"format":"purity-browser-native-local-receipt-history-v1","trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"local_author_pubkey":s["private_material"]["local_author_pubkey"],"role":s["state"]["role"],"journal_revision":revision,"writer_epoch":epoch,"proposal_count":count.to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserLocalReceiptHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
