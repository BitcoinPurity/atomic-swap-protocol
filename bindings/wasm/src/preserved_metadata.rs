use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    recovery_authorization::{counter, fields, hash, number},
    state::BrowserSwapState,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
fn invalid() -> JsValue {
    JsValue::from_str("invalid preserved recovery metadata")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
#[wasm_bindgen]
pub fn validate_browser_preserved_metadata(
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
    let rev = number(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    if rev > 1_048_575 {
        return Err(invalid());
    }
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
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
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    private.as_object().ok_or_else(invalid)?;
    runtime.as_object().ok_or_else(invalid)?;
    let actions = snapshot["outbox"].as_array().ok_or_else(invalid)?;
    if actions.len() > 1024 {
        return Err(invalid());
    }
    fields(
        &snapshot["state"],
        &[
            "role",
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
            "secret_exposure_possible",
            "settled",
            "recovery_only",
        ],
    )?;
    if snapshot["state"]
        .as_object()
        .ok_or_else(invalid)?
        .iter()
        .any(|(k, v)| k != "role" && !v.is_boolean())
    {
        return Err(invalid());
    }
    let context = text(&private["signed_context_json"])?;
    let actor = text(&private["local_author_pubkey"])?;
    let native = BrowserSwapState::new(context, actor)?;
    let meta = parse(&native.snapshot())?;
    if meta["trade_id"] != snapshot["trade_id"]
        || meta["agreement_id"] != snapshot["agreement_id"]
        || meta["state"]["role"] != snapshot["state"]["role"]
    {
        return Err(invalid());
    }
    for key in [
        "managed_refunds",
        "inventory_resolution",
        "negotiation_binding",
    ] {
        if runtime.get(key).is_some() {
            return Err(invalid());
        }
    }
    let mut managed_count = 0;
    if let Some(projection) = private.get("managed_refunds") {
        fields(projection, &["format", "entries"])?;
        let entries = projection["entries"].as_array().ok_or_else(invalid)?;
        if projection["format"] != "purity-browser-managed-refunds-v1"
            || entries.is_empty()
            || entries.len() > 129
        {
            return Err(invalid());
        }
        crate::control_history::validate_history(HistoryInput::Parsed(snapshot), revision, epoch)?;
        let frozen = &private["frozen_funding"];
        let frozen_checked = parse(&crate::funding::validate_frozen_browser_funding(
            context,
            text(&frozen["request_json"])?,
            actor,
            text(&frozen["frozen_at_utc"])?,
        )?)?;
        if frozen_checked
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .any(|(k, v)| frozen[k] != *v)
        {
            return Err(invalid());
        }
        if private.get("emergency_refunds").is_some() {
            crate::refund_history::validate_emergency_history(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
            )?;
        }
        let mut sources = Vec::new();
        let mut txids = BTreeSet::new();
        let mut add = |kind: &str, candidate: Value, record: &Value| -> Result<(), JsValue> {
            let checked = parse(&crate::refund::validate_browser_refund_record(
                context,
                text(&frozen["request_json"])?,
                actor,
                text(&frozen["frozen_at_utc"])?,
                &record.to_string(),
            )?)?;
            if checked != *record
                || !txids.insert(text(&record["txid"])?.to_owned())
                || sources.len() >= 129
            {
                return Err(invalid());
            }
            sources.push(json!({"source":kind,"candidate_context":candidate,"action_id":format!("refund:{}",text(&record["txid"])?),"txid":record["txid"],"wtxid":record["wtxid"],"record":record}));
            Ok(())
        };
        if let Some(queued) = private.get("queued_refund") {
            add("ordinary", Value::Null, &queued["record"])?;
        }
        if let Some(emergency) = private.get("emergency_refunds") {
            for candidate in emergency.as_array().ok_or_else(invalid)? {
                hash(&candidate["context"])?;
                add(
                    "emergency",
                    candidate["context"].clone(),
                    &candidate["body"]["record"],
                )?;
            }
        }
        if entries.len() > sources.len()
            || snapshot["state"]["recovery_only"] == false && entries.len() != sources.len()
        {
            return Err(invalid());
        }
        let history = private["recovery_authorizations"]
            .as_array()
            .ok_or_else(invalid)?;
        let mut checked_authorities = BTreeSet::new();
        let mut managed_ids = BTreeSet::new();
        for (entry, source) in entries.iter().zip(&sources) {
            fields(
                entry,
                &[
                    "source",
                    "candidate_context",
                    "action_id",
                    "txid",
                    "wtxid",
                    "authorization_context",
                ],
            )?;
            hash(&entry["authorization_context"])?;
            let mut expected = source.clone();
            expected
                .as_object_mut()
                .ok_or_else(invalid)?
                .remove("record");
            expected["authorization_context"] = entry["authorization_context"].clone();
            if *entry != expected {
                return Err(invalid());
            }
            let authority = text(&entry["authorization_context"])?;
            if checked_authorities.insert(authority.to_owned()) {
                let record = history
                    .iter()
                    .find(|r| r["context"] == authority)
                    .ok_or_else(invalid)?;
                let checked = if record["body"]["kind"] == "browser-watch-resume-authorization-v1" {
                    crate::watch_authorization::validate(context, actor, &record.to_string())?
                } else {
                    crate::recovery_authorization::validate(context, actor, &record.to_string())?
                };
                if checked != *record || record["body"]["origin"] != private["recovery_origin"] {
                    return Err(invalid());
                }
            }
            let found: Vec<_> = actions
                .iter()
                .filter(|a| a["action_id"] == source["action_id"])
                .collect();
            if found.len() != 1 {
                return Err(invalid());
            }
            fields(found[0], &["action_id", "kind", "payload", "acknowledged"])?;
            if !found[0]["acknowledged"].is_boolean() {
                return Err(invalid());
            }
            let mut action = found[0].clone();
            action["acknowledged"] = false.into();
            if action
                != json!({"action_id":source["action_id"],"kind":"BROADCAST_REFUND","payload":{"type":"BROADCAST_REFUND","txid":source["txid"],"raw_hex":source["record"]["signed_tx_hex"]},"acknowledged":false})
            {
                return Err(invalid());
            }
            managed_ids.insert(text(&source["action_id"])?.to_owned());
        }
        if actions
            .iter()
            .filter(|a| a["kind"] == "BROADCAST_REFUND")
            .any(|a| {
                !a["action_id"]
                    .as_str()
                    .is_some_and(|id| managed_ids.contains(id))
            })
        {
            return Err(invalid());
        }
        managed_count = entries.len();
    }
    let checkpoint = private.get("inventory_resolution");
    if let Some(checkpoint) = checkpoint {
        fields(checkpoint, &["format", "ledger_json"])?;
        if checkpoint["format"] != "purity-browser-inventory-checkpoint-v1"
            || snapshot["state"]["recovery_only"] != true
        {
            return Err(invalid());
        }
        let raw = text(&checkpoint["ledger_json"])?;
        let ledger = parse(raw)?;
        let last = ledger["entries"]
            .as_array()
            .ok_or_else(invalid)?
            .last()
            .ok_or_else(invalid)?;
        if last["kind"] != "Resolution"
            || crate::order_ledger::validate_browser_order_ledger(
                raw,
                text(&last["recorded_at_utc"])?,
            )? != raw
        {
            return Err(invalid());
        }
        let record = parse(text(&last["record_json"])?)?;
        let body = &record["body"];
        if parse(text(&body["context_json"])?)? != parse(context)?
            || body["trade_id"] != snapshot["trade_id"]
            || body["agreement_id"] != snapshot["agreement_id"]
            || body["keys"]["identity_pubkey"] != actor
            || ledger["order_id"] != body["order_id"]
            || number(&body["binding"]["swap_revision"])?
                .checked_add(1)
                .ok_or_else(invalid)?
                > rev
            || counter(&body["binding"]["writer_epoch"])? > ep
        {
            return Err(invalid());
        }
    }
    let negotiation = private.get("negotiation_binding");
    if negotiation.is_some() {
        let checked = parse(&crate::negotiated::validate_binding(HistoryInput::Parsed(
            snapshot,
        ))?)?;
        if checked["trade_id"] != snapshot["trade_id"]
            || checked["agreement_id"] != snapshot["agreement_id"]
            || checked["funds_authorized"] != false
            || checked["secret_exposure_authorized"] != false
        {
            return Err(invalid());
        }
    }
    let summary = json!({"format":"purity-browser-native-preserved-metadata-v1","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":actor,"role":snapshot["state"]["role"],"journal_revision":revision,"writer_epoch":epoch,"managed_refund_count":managed_count.to_string(),"inventory_checkpoint_count":if checkpoint.is_some(){"1"}else{"0"},"negotiation_binding_count":if negotiation.is_some(){"1"}else{"0"},"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPreservedMetadata/v1",
        "metadata_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
