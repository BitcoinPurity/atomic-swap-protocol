use crate::history_input::{HistoryInput, HistorySummary, VerifiedBaseHistory};
use crate::{
    local_receipt::{active, canonical, event, parse, text},
    recovery_authorization::{counter, fields, hash, number},
    settlement::BrowserSettlementReview,
    transactions::{decode, Context},
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser peer public receipt")
}
#[wasm_bindgen]
pub fn browser_public_receipt_subscription(
    context: &str,
    actor: &str,
    url: &str,
) -> Result<String, JsValue> {
    browser_public_receipt_subscription_with_agreements(context, actor, url, None)
}
pub(super) fn browser_public_receipt_subscription_with_agreements(
    context: &str,
    actor: &str,
    url: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    crate::order_messages::validate_private_relay_endpoint(url)?;
    let c: Context = decode(context)?;
    let agreement = c.agreement_with(agreements)?;
    let terms = agreement.validated();
    let v = terms.terms();
    let peer = if v["maker_pubkey"] == actor {
        text(&v["taker_pubkey"])?
    } else if v["taker_pubkey"] == actor {
        text(&v["maker_pubkey"])?
    } else {
        return Err(invalid());
    };
    let original = parse(context)?;
    let network = &original["order"]["network_context"];
    let filter = json!({"message_types":["TRADE_RECEIPT"],"authors":[peer]});
    let filter_hash = purity_wire::digest("Purity/BrowserPublicReceiptFilter/v1", &filter)
        .map_err(|_| invalid())?;
    let source_id=purity_wire::digest("Purity/BrowserPublicReceiptSource/v1",&json!({"relay_url":url,"trade_id":terms.trade_id(),"network_context":network,"filter":filter})).map_err(|_|invalid())?;
    Ok(json!({"format":"purity-browser-public-receipt-subscription-v1","trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"local_author_pubkey":actor,"peer_pubkey":peer,"network_context":network,"filter":filter,"filter_hash":filter_hash,"source_id":source_id,"relay_url":url}).to_string())
}
#[wasm_bindgen]
pub fn validate_browser_peer_public_receipt(
    context: &str,
    actor: &str,
    ready: &str,
    raw: &str,
    now: &str,
) -> Result<String, JsValue> {
    validate_browser_peer_public_receipt_with_agreements(context, actor, ready, raw, now, None)
}
pub(super) fn validate_browser_peer_public_receipt_with_agreements(
    context: &str,
    actor: &str,
    ready: &str,
    raw: &str,
    now: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    let at = crate::swap::integer(now)?;
    let ev = event(raw, at)?;
    let mut claim = crate::receipt_intake::claim_with_agreements(
        context, actor, ready, &ev, at, false, true, agreements,
    )?;
    let map = claim.as_object_mut().ok_or_else(invalid)?;
    map.insert(
        "format".into(),
        json!("purity-browser-peer-public-receipt-v1"),
    );
    let id = map.remove("inner_event_id").ok_or_else(invalid)?;
    let bytes = map.remove("inner_event_json").ok_or_else(invalid)?;
    map.insert("event_id".into(), id);
    map.insert("event_json".into(), bytes);
    Ok(claim.to_string())
}
fn source_with_agreements(
    context: &str,
    actor: &str,
    v: &Value,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<Value, JsValue> {
    fields(
        v,
        &[
            "relay_url",
            "subscription_id",
            "cursor",
            "filter_hash",
            "source_id",
        ],
    )?;
    crate::private_history::source(
        &json!({"relay_url":v["relay_url"],"subscription_id":v["subscription_id"],"cursor":v["cursor"]}),
    )?;
    let expected = parse(&browser_public_receipt_subscription_with_agreements(
        context,
        actor,
        text(&v["relay_url"])?,
        agreements,
    )?)?;
    if v["filter_hash"] != expected["filter_hash"] || v["source_id"] != expected["source_id"] {
        return Err(invalid());
    }
    Ok(expected)
}
#[wasm_bindgen]
pub fn validate_browser_peer_public_receipt_history(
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
    if s["runtime"].get("peer_public_receipts").is_some()
        || s["private_material"]
            .get("public_receipt_sources")
            .is_some()
    {
        return Err(invalid());
    }
    let rows = s["private_material"].get("peer_public_receipts");
    let sources = s["runtime"].get("public_receipt_sources");
    let mut count = 0;
    let mut source_count = 0;
    if let Some(rows) = rows {
        if base.is_none() {
            crate::control_history::validate_with_agreements(
                HistoryInput::Parsed(s),
                revision,
                epoch,
                agreements,
            )?;
        }
        let rows = rows.as_array().ok_or_else(invalid)?;
        let sources = sources.and_then(Value::as_object).ok_or_else(invalid)?;
        if rows.is_empty()
            || rows.len() > 32
            || sources.is_empty()
            || sources.len() > 8
            || s["state"]["ready_sent"] != true
            || s["state"]["watch_installed"] != true
        {
            return Err(invalid());
        }
        let context = text(&s["private_material"]["signed_context_json"])?;
        let actor = text(&s["private_material"]["local_author_pubkey"])?;
        let ready = text(&s["runtime"]["local_ready_json"])?;
        let mut seen = BTreeSet::new();
        let mut pr = None;
        let mut pe = 0;
        let mut pt = 0;
        for r in rows {
            let before = counter(&r["source_revision"])?;
            let e = counter(&r["source_epoch"])?;
            let at = number(&r["received_at_utc"])?;
            let expected = parse(&validate_browser_peer_public_receipt_with_agreements(
                context,
                actor,
                ready,
                text(&r["event_json"])?,
                text(&r["received_at_utc"])?,
                agreements,
            )?)?;
            let mut keys = expected
                .as_object()
                .ok_or_else(invalid)?
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>();
            keys.extend([
                "first_source",
                "received_at_utc",
                "source_revision",
                "source_epoch",
            ]);
            fields(r, &keys)?;
            if expected
                .as_object()
                .ok_or_else(invalid)?
                .iter()
                .any(|(k, v)| r[k] != *v)
                || before >= rev
                || pr.is_some_and(|p| before <= p)
                || e < pe
                || e > ep
                || at < pt
                || !seen.insert(text(&r["event_id"])?.to_owned())
                || r["trade_id"] != s["trade_id"]
                || r["agreement_id"] != s["agreement_id"]
                || r["local_role"] != s["state"]["role"]
            {
                return Err(invalid());
            }
            let spec = source_with_agreements(context, actor, &r["first_source"], agreements)?;
            let progress = sources.get(text(&spec["source_id"])?).ok_or_else(invalid)?;
            if number(&progress["observed_at_utc"])? < at {
                return Err(invalid());
            }
            pr = Some(before);
            pe = e;
            pt = at;
        }
        for (id, p) in sources {
            fields(
                p,
                &[
                    "relay_url",
                    "filter_hash",
                    "subscription_id",
                    "cursor",
                    "event_id",
                    "observed_at_utc",
                ],
            )?;
            hash(&p["event_id"])?;
            source_with_agreements(
                context,
                actor,
                &json!({"relay_url":p["relay_url"],"filter_hash":p["filter_hash"],"source_id":id,"subscription_id":p["subscription_id"],"cursor":p["cursor"]}),
                agreements,
            )?;
            let record = rows
                .iter()
                .find(|r| r["event_id"] == p["event_id"])
                .ok_or_else(invalid)?;
            if number(&p["observed_at_utc"])? < number(&record["received_at_utc"])? {
                return Err(invalid());
            }
        }
        count = rows.len();
        source_count = sources.len();
    } else if sources.is_some() {
        return Err(invalid());
    }
    let summary = json!({"format":"purity-browser-native-peer-public-receipt-history-v1","trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"local_author_pubkey":s["private_material"]["local_author_pubkey"],"role":s["state"]["role"],"journal_revision":revision,"writer_epoch":epoch,"receipt_count":count.to_string(),"source_count":source_count.to_string(),"settlement_verified":false,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPeerPublicReceiptHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
#[wasm_bindgen]
impl BrowserSettlementReview {
    pub fn review_saved_public_receipt_pair(
        &self,
        snapshot: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let s = parse(snapshot)?;
        let p = parse(&self.prepare_receipt_body(now)?)?;
        active(&s, &p)?;
        crate::public_receipt_signature::validate_history(
            HistoryInput::Parsed(&s),
            text(&p["journal_revision"])?,
            text(&p["writer_epoch"])?,
        )?;
        let find = |key: &str| -> Result<String, JsValue> {
            let r = s["private_material"][key]
                .as_array()
                .ok_or_else(invalid)?
                .iter()
                .rev()
                .find(|r| {
                    parse(text(&r["event_json"]).unwrap_or(""))
                        .is_ok_and(|e| e["payload"]["receipt_id"] == p["receipt_id"])
                })
                .ok_or_else(invalid)?;
            let ev = event(text(&r["event_json"])?, crate::swap::integer(now)?)?;
            canonical(ev.value())
        };
        let own = find("local_public_receipts")?;
        let peer = find("peer_public_receipts")?;
        let mut pair = parse(&self.verify_receipt_pair(&own, &peer, now)?)?;
        pair["format"] = json!("purity-browser-saved-public-receipt-pair-v1");
        Ok(pair.to_string())
    }
}

#[wasm_bindgen]
pub fn validate_public_receipt_frame(raw: &str, now: &str) -> Result<String, JsValue> {
    crate::private_intake::validate_mailbox_frame(raw, now, "TRADE_RECEIPT", "event_json")
}
