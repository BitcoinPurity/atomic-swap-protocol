use crate::history_input::{HistoryInput, HistorySummary, VerifiedBaseHistory};
use crate::{
    recovery_authorization::{counter, fields, hash, number},
    transactions::{decode, Context},
};
use purity_swap::Role;
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser peer receipt claim")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
#[allow(clippy::too_many_arguments)]
pub(super) fn claim_with_agreements(
    context: &str,
    actor: &str,
    ready_raw: &str,
    event: &VerifiedEvent,
    at: u64,
    local: bool,
    public: bool,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<Value, JsValue> {
    let c: Context = decode(context)?;
    let agreement = c.agreement_with(agreements)?;
    let terms = agreement.validated();
    let value = terms.terms();
    let source: Value = decode(context)?;
    let maker = value["maker_pubkey"] == actor;
    let taker = value["taker_pubkey"] == actor;
    let role = if (value["initiator_party"] == "maker") == maker {
        Role::Initiator
    } else {
        Role::Participant
    };
    let ready: Value = decode(ready_raw)?;
    let ready_at = number(&ready["created_at"])?;
    let ready = purity_wire::verify(
        ready_raw.as_bytes(),
        VerifyTime {
            now: ready_at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    agreement
        .validate_ready(&ready, role, ready_at)
        .map_err(|_| invalid())?;
    let own = &source[if maker { "order" } else { "take" }];
    let payload = &event.value()["payload"];
    let body = &payload["receipt_body"];
    let (base, quote) = if terms.first().chain_profile == value["context"]["base_chain_profile"] {
        (terms.first().amount, terms.second().amount)
    } else {
        (terms.second().amount, terms.first().amount)
    };
    if maker == taker
        || at < ready_at
        || ready.author() != actor
        || event.kind()
            != if public {
                "TRADE_RECEIPT"
            } else {
                "RECEIPT_PROPOSE"
            }
        || event.value()["protocol"]
            != if public {
                "purity-order"
            } else {
                "purity-swap"
            }
        || event.author()
            != if local {
                actor
            } else {
                text(
                    &value[if maker {
                        "taker_pubkey"
                    } else {
                        "maker_pubkey"
                    }],
                )?
            }
        || event.value()["network_context"] != own["network_context"]
        || (!public && payload["trade_id"] != terms.trade_id())
        || (!public && payload["agreement_id"] != terms.agreement_id())
        || body["trade_id"] != terms.trade_id()
        || body["agreement_id"] != terms.agreement_id()
        || body["order_id"] != value["order_id"]
        || body["maker_pubkey"] != value["maker_pubkey"]
        || body["taker_pubkey"] != value["taker_pubkey"]
        || body["context"] != value["context"]
        || body["price"] != source["order"]["payload"]["price"]
        || number(&body["base_amount"])? != base
        || number(&body["quote_amount"])? != quote
    {
        return Err(invalid());
    }
    Ok(
        json!({"format":"purity-browser-peer-receipt-proposal-v1","trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"local_author_pubkey":actor,"peer_pubkey":event.author(),"local_role":if role==Role::Initiator{"Initiator"}else{"Participant"},"inner_event_id":event.id(),"inner_event_json":String::from_utf8(purity_wire::canonical(event.value()).map_err(|_|invalid())?).map_err(|_|invalid())?,"receipt_id":payload["receipt_id"],"settlement_verified":false,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
    )
}
pub(super) fn proposal(
    context: &str,
    actor: &str,
    ready: &str,
    event: &VerifiedEvent,
    at: u64,
    local: bool,
) -> Result<Value, JsValue> {
    proposal_with_agreements(context, actor, ready, event, at, local, None)
}
pub(super) fn proposal_with_agreements(
    context: &str,
    actor: &str,
    ready: &str,
    event: &VerifiedEvent,
    at: u64,
    local: bool,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<Value, JsValue> {
    claim_with_agreements(context, actor, ready, event, at, local, false, agreements)
}
#[wasm_bindgen]
pub fn validate_browser_peer_receipt_proposal(
    context: &str,
    actor: &str,
    ready: &str,
    inner: &str,
    now: &str,
) -> Result<String, JsValue> {
    let at = crate::swap::integer(now)?;
    let event = purity_wire::verify(
        inner.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(proposal(context, actor, ready, &event, at, false)?.to_string())
}
#[wasm_bindgen]
pub fn open_browser_peer_receipt_proposal(
    context: &str,
    actor: &str,
    ready: &str,
    outer: &str,
    key: &str,
    now: &str,
) -> Result<String, JsValue> {
    open_browser_peer_receipt_proposal_with_agreements(context, actor, ready, outer, key, now, None)
}
pub(super) fn open_browser_peer_receipt_proposal_with_agreements(
    context: &str,
    actor: &str,
    ready: &str,
    outer: &str,
    key: &str,
    now: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    let (pinned, envelope, inner) = crate::private_intake::opened_peer_with_agreements(
        context, actor, outer, key, now, agreements,
    )?;
    let mut result = proposal_with_agreements(
        context,
        actor,
        ready,
        &inner,
        crate::swap::integer(now)?,
        false,
        agreements,
    )?;
    if result["peer_pubkey"] != pinned.metadata["peer_pubkey"] {
        return Err(invalid());
    }
    result["outer_event_id"] = envelope.id().into();
    Ok(result.to_string())
}
#[wasm_bindgen]
pub fn validate_browser_peer_receipt_history(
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
    let snapshot = parsed.as_ref();
    if base.is_some_and(|verified| !verified.matches(snapshot, revision, epoch)) {
        return Err(invalid());
    }
    fields(
        snapshot,
        &[
            "trade_id",
            "agreement_id",
            "state",
            "private_material",
            "runtime",
            "outbox",
        ],
    )?;
    let rev = number(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    if rev > 1_048_575 {
        return Err(invalid());
    }
    let private = snapshot["private_material"]
        .as_object()
        .ok_or_else(invalid)?;
    let runtime = snapshot["runtime"].as_object().ok_or_else(invalid)?;
    if runtime.contains_key("peer_receipt_proposals")
        || private.contains_key("receipt_proposal_sources")
    {
        return Err(invalid());
    }
    let entries = private.get("peer_receipt_proposals");
    let sources = runtime.get("receipt_proposal_sources");
    let mut count = 0;
    let mut source_count = 0;
    if let Some(entries) = entries {
        if base.is_none() {
            crate::control_history::validate_with_agreements(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
                agreements,
            )?;
            crate::private_history::validate_with_agreements(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
                agreements,
            )?;
        }
        let entries = entries.as_array().ok_or_else(invalid)?;
        let sources = sources.and_then(Value::as_object).ok_or_else(invalid)?;
        if entries.is_empty()
            || entries.len() > 32
            || sources.is_empty()
            || sources.len() > 8
            || snapshot["state"]["ready_sent"] != true
            || snapshot["state"]["watch_installed"] != true
        {
            return Err(invalid());
        }
        let context = text(&snapshot["private_material"]["signed_context_json"])?;
        let actor = text(&snapshot["private_material"]["local_author_pubkey"])?;
        let ready = text(&snapshot["runtime"]["local_ready_json"])?;
        let key = text(&snapshot["private_material"]["negotiation_keys"]["encryption_key_hex"])?;
        let mut seen = BTreeSet::new();
        let mut previous = None;
        let mut previous_epoch = 0;
        let mut previous_utc = 0;
        for entry in entries {
            let at = number(&entry["received_at_utc"])?;
            let before = number(&entry["source_revision"])?;
            let source_epoch = counter(&entry["source_epoch"])?;
            let expected = parse(&open_browser_peer_receipt_proposal_with_agreements(
                context,
                actor,
                ready,
                text(&entry["outer_event_json"])?,
                key,
                text(&entry["received_at_utc"])?,
                agreements,
            )?)?;
            let mut keys: Vec<_> = expected
                .as_object()
                .ok_or_else(invalid)?
                .keys()
                .map(String::as_str)
                .collect();
            keys.extend([
                "outer_event_json",
                "first_source",
                "received_at_utc",
                "source_revision",
                "source_epoch",
            ]);
            fields(entry, &keys)?;
            if expected
                .as_object()
                .ok_or_else(invalid)?
                .iter()
                .any(|(k, v)| entry[k] != *v)
                || before >= rev
                || previous.is_some_and(|p| before <= p)
                || source_epoch > ep
                || source_epoch < previous_epoch
                || at < previous_utc
                || !seen.insert(text(&entry["inner_event_id"])?.to_owned())
                || entry["trade_id"] != snapshot["trade_id"]
                || entry["agreement_id"] != snapshot["agreement_id"]
                || entry["local_role"] != snapshot["state"]["role"]
            {
                return Err(invalid());
            }
            crate::private_history::source(&entry["first_source"])?;
            let url = text(&entry["first_source"]["relay_url"])?;
            let progress = sources.get(url).ok_or_else(invalid)?;
            if number(&progress["observed_at_utc"])? < at {
                return Err(invalid());
            }
            previous = Some(before);
            previous_epoch = source_epoch;
            previous_utc = at;
        }
        for (url, progress) in sources {
            fields(
                progress,
                &[
                    "subscription_id",
                    "cursor",
                    "inner_event_id",
                    "outer_event_id",
                    "observed_at_utc",
                ],
            )?;
            crate::private_history::source(
                &json!({"relay_url":url,"subscription_id":progress["subscription_id"],"cursor":progress["cursor"]}),
            )?;
            hash(&progress["outer_event_id"])?;
            let id = text(&progress["inner_event_id"])?;
            let record = entries
                .iter()
                .find(|e| e["inner_event_id"] == id)
                .ok_or_else(invalid)?;
            if number(&progress["observed_at_utc"])? < number(&record["received_at_utc"])? {
                return Err(invalid());
            }
        }
        count = entries.len();
        source_count = sources.len();
    } else if sources.is_some() {
        return Err(invalid());
    }
    let summary = json!({"format":"purity-browser-native-peer-receipt-history-v1","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":snapshot["private_material"]["local_author_pubkey"],"role":snapshot["state"]["role"],"journal_revision":revision,"writer_epoch":epoch,"proposal_count":count.to_string(),"source_count":source_count.to_string(),"settlement_verified":false,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPeerReceiptHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
