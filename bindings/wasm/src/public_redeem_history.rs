use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    funding::{validate_frozen_browser_funding, validate_frozen_browser_spend},
    mempool::validate_browser_mempool_preimage,
    participant::{validate_browser_initiator_redeem, validate_browser_participant_redeem},
    recovery_authorization::{counter, fields, hash, number},
    state::BrowserSwapState,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native public-secret redeem history")
}
fn text(value: &Value) -> Result<&str, JsValue> {
    value.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    if raw.len() > 8_388_608 {
        return Err(invalid());
    }
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn digest(tag: &str, value: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, value).map_err(|_| invalid())
}
fn entries(value: &Value) -> Result<&Vec<Value>, JsValue> {
    let values = value.as_array().ok_or_else(invalid)?;
    if values.is_empty() || values.len() > 128 {
        return Err(invalid());
    }
    Ok(values)
}

struct Source<'a> {
    context: &'a str,
    actor: &'a str,
    request: &'a str,
    frozen_at: &'a str,
    known: Vec<Value>,
    notice: Option<String>,
    node_version: &'static str,
    origin: Value,
}
fn source(snapshot: &Value, initiator: bool) -> Result<Source<'_>, JsValue> {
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
    private.as_object().ok_or_else(invalid)?;
    let runtime = &snapshot["runtime"];
    runtime.as_object().ok_or_else(invalid)?;
    snapshot["outbox"].as_array().ok_or_else(invalid)?;
    let context = text(&private["signed_context_json"])?;
    let actor = text(&private["local_author_pubkey"])?;
    let role = if initiator {
        "Initiator"
    } else {
        "Participant"
    };
    let state = &snapshot["state"];
    fields(
        state,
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
    let control = BrowserSwapState::recover(context, actor, &runtime["control"].to_string())?;
    let meta = parse(&control.snapshot())?;
    if meta["trade_id"] != snapshot["trade_id"]
        || meta["agreement_id"] != snapshot["agreement_id"]
        || state["role"] != role
        || meta["state"]["role"] != role
    {
        return Err(invalid());
    }
    for (key, value) in state.as_object().ok_or_else(invalid)? {
        if key != "role" && !value.is_boolean()
            || key != "recovery_only" && runtime["control"]["state"][key] != *value
        {
            return Err(invalid());
        }
    }
    if runtime["control"]["state"]["recovery_only"] == true && state["recovery_only"] != true
        || [
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
        ]
        .iter()
        .any(|k| state[k] != true)
        || initiator && state["secret_exposure_possible"] != true
    {
        return Err(invalid());
    }
    let frozen = &private["frozen_funding"];
    let request = text(&frozen["request_json"])?;
    let frozen_at = text(&frozen["frozen_at_utc"])?;
    let valid = parse(&validate_frozen_browser_funding(
        context, request, actor, frozen_at,
    )?)?;
    if valid
        .as_object()
        .ok_or_else(invalid)?
        .iter()
        .any(|(k, v)| frozen[k] != *v)
        || frozen["trade_id"] != snapshot["trade_id"]
        || frozen["agreement_id"] != snapshot["agreement_id"]
        || frozen["leg"] != if initiator { "first" } else { "second" }
    {
        return Err(invalid());
    }
    let requested = parse(request)?;
    let pair = json!([
        requested["funding"]["initiator_ready"],
        requested["funding"]["participant_ready"]
    ]);
    let local = if initiator { 0 } else { 1 };
    if parse(text(&runtime["local_ready_json"])?)? != pair[local]
        || parse(text(&runtime["peer_ready_json"])?)? != pair[1 - local]
    {
        return Err(invalid());
    }
    let mut known = Vec::new();
    if let Some(value) = private.get("observed_mempool_preimage") {
        if runtime["public_mempool_preimage_observed"] != true {
            return Err(invalid());
        }
        let checked = parse(&validate_browser_mempool_preimage(
            context,
            request,
            actor,
            frozen_at,
            &value.to_string(),
        )?)?;
        if checked != *value || checked["leg"] != frozen["leg"] {
            return Err(invalid());
        }
        known.push(checked);
    }
    if let Some(secret) = private.get("observed_secret") {
        if runtime["public_secret_observed"] != true {
            return Err(invalid());
        }
        let spends: Vec<_> = private
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .filter(|(k, _)| {
                k.strip_prefix("funding_spend_")
                    .is_some_and(|s| s.parse::<u64>().is_ok_and(|n| n > 0 && n.to_string() == s))
            })
            .collect();
        if spends.len() > 256 {
            return Err(invalid());
        }
        let (_, record) = spends
            .into_iter()
            .find(|(_, r)| {
                r["secret_hex"] == secret["secret_hex"]
                    && r["secret_hash"] == secret["secret_hash"]
                    && r["spending_txid"] == secret["source_txid"]
                    && r["spending_wtxid"] == secret["source_wtxid"]
            })
            .ok_or_else(invalid)?;
        let checked = parse(&validate_frozen_browser_spend(
            context,
            request,
            actor,
            frozen_at,
            &record.to_string(),
        )?)?;
        let observation = &checked["funding_observation"];
        let spend = &observation["funding"]["spend"];
        if checked != *record
            || observation["leg"] != frozen["leg"]
            || *secret
                != json!({"format":"purity-browser-observed-secret-v1", "trade_id":observation["trade_id"], "agreement_id":observation["agreement_id"], "secret_hash":checked["secret_hash"], "secret_hex":checked["secret_hex"], "source_txid":checked["spending_txid"], "source_wtxid":checked["spending_wtxid"], "source_block_hash":spend["block_hash"], "source_height":spend["height"], "observed_at_utc":observation["checked_at_utc"]})
        {
            return Err(invalid());
        }
        known.push(checked);
    }
    if known.is_empty()
        || known
            .iter()
            .any(|k| k["secret_hex"] != known[0]["secret_hex"])
    {
        return Err(invalid());
    }
    let notice = if initiator {
        let mut notices = Vec::new();
        if let Some(value) = private.get("private_peer_funding_notice") {
            notices.push(text(&value["inner_event_json"])?.to_owned());
        }
        if let Some(value) = private.get("first_reveal_exposure") {
            let risk = parse(text(
                &value["record"]["signature_record"]["risk_request_json"],
            )?)?;
            notices.push(risk["second_notice"].to_string());
        }
        let first = notices.first().ok_or_else(invalid)?;
        let event: Value = crate::transactions::decode(first)?;
        for raw in &notices {
            let parsed: Value = crate::transactions::decode(raw)?;
            if parsed != event {
                return Err(invalid());
            }
        }
        let binding = parse(&crate::validate_browser_funding_notice(
            context,
            actor,
            first,
            text(&event["created_at"])?,
        )?)?;
        if event["payload"]["ready_events"] != pair
            || binding["format"] != "purity-browser-funding-notice-v1"
            || binding["trade_id"] != snapshot["trade_id"]
            || binding["agreement_id"] != snapshot["agreement_id"]
            || binding["local_author_pubkey"] != actor
            || binding["leg"] != "second"
            || binding["sender_pubkey"] == actor
            || binding["inner_event_id"] != event["event_id"]
            || parse(text(&binding["inner_event_json"])?)? != event
            || binding["funds_authorized"] != false
            || binding["secret_exposure_authorized"] != false
        {
            return Err(invalid());
        }
        Some(first.clone())
    } else {
        None
    };
    let data = parse(context)?;
    let profile = &data["accept"]["payload"]["settlement"]
        [if initiator { "second" } else { "first" }]["chain_profile"];
    let limits = &data["asset_limits"];
    let node_version = if *profile == limits["quote_chain_profile"] {
        "310100"
    } else if *profile == limits["base_chain_profile"] {
        "290400"
    } else {
        return Err(invalid());
    };
    Ok(Source {
        context,
        actor,
        request,
        frozen_at,
        known,
        notice,
        node_version,
        origin: private
            .get("recovery_origin")
            .cloned()
            .unwrap_or(Value::Null),
    })
}

fn signed_record(source: &Source<'_>, record: &Value) -> Result<(), JsValue> {
    let known = source
        .known
        .iter()
        .find(|value| {
            digest("Purity/BrowserPublicKnowledge/v1", value)
                .is_ok_and(|id| record["plan"]["knowledge_id"] == id)
        })
        .ok_or_else(invalid)?;
    let raw = if let Some(notice) = &source.notice {
        validate_browser_initiator_redeem(
            source.context,
            source.request,
            source.actor,
            source.frozen_at,
            &known.to_string(),
            notice,
            &record.to_string(),
        )?
    } else {
        validate_browser_participant_redeem(
            source.context,
            source.request,
            source.actor,
            source.frozen_at,
            &known.to_string(),
            &record.to_string(),
        )?
    };
    if parse(&raw)? != *record {
        return Err(invalid());
    }
    Ok(())
}

fn assessment(value: &Value, record: &Value, node_version: &str) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "plan",
            "node_hint",
            "fee_hint",
            "fee_policy",
            "effective_sat_per_kvb",
            "required_fee_sat",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ],
    )?;
    if [
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
    ]
    .iter()
    .any(|k| value[k] != false)
        || value["plan"] != record["plan"]
    {
        return Err(invalid());
    }
    let target = &value["plan"]["target"];
    let hint = &value["node_hint"];
    let electrum = hint["source"] == "electrum_outpoint_hint";
    let mut hint_keys = vec![
        "source",
        "txid",
        "vout",
        "tip_hash",
        "tip_height",
        "tip_mtp",
        "tip_chainwork",
        "node_version",
        "chain_utxo",
        "funds_authorized",
        "broadcast_authorized",
    ];
    if !electrum {
        hint_keys.extend(["mempool_sequence", "rbf", "mempool_utxo", "spend"]);
    }
    fields(hint, &hint_keys)?;
    let utxo = json!({"amount_sat":target["amount_sat"], "script_pubkey":target["script_pubkey"], "confirmations":target["confirmations"], "coinbase":false});
    if hint["txid"] != target["funding_txid"]
        || hint["vout"] != target["funding_vout"]
        || hint["tip_hash"] != target["tip_hash"]
        || hint["tip_height"] != target["tip_height"]
        || hint["tip_mtp"] != target["mtp"]
        || hint["tip_chainwork"] != target["tip_chainwork"]
        || hint["funds_authorized"] != false
        || hint["broadcast_authorized"] != false
        || hint["chain_utxo"] != utxo
    {
        return Err(invalid());
    }
    let replacement = &value["plan"]["parameters"]["policy"]["require_replacement"];
    if electrum {
        if hint["node_version"] != Value::Null || replacement != &Value::Bool(false) {
            return Err(invalid());
        }
    } else if hint["source"] != "core_outpoint_hint"
        || hint["node_version"] != node_version
        || number(&hint["mempool_sequence"])? == 0
        || !matches!(hint["rbf"].as_str(), Some("always" | "unknown"))
        || replacement == &Value::Bool(true) && hint["rbf"] != "always"
        || !hint["spend"].is_null()
        || hint["mempool_utxo"] != utxo
    {
        return Err(invalid());
    }
    let policy = &value["fee_policy"];
    let fee = &value["fee_hint"];
    fields(
        policy,
        &[
            "target_blocks",
            "min_sat_per_kvb",
            "max_sat_per_kvb",
            "require_estimate",
        ],
    )?;
    let mut fee_keys = vec![
        "source",
        "requested_blocks",
        "tip_hash",
        "tip_height",
        "tip_mtp",
        "tip_chainwork",
        "estimate",
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
    ];
    let minimum_keys = ["mempool_min_sat_per_kvb", "relay_min_sat_per_kvb"];
    if !electrum {
        fee_keys.extend(minimum_keys);
    }
    fields(fee, &fee_keys)?;
    let blocks = number(&policy["target_blocks"])?;
    let mut rate = number(&policy["min_sat_per_kvb"])?;
    let cap = number(&policy["max_sat_per_kvb"])?;
    if blocks == 0
        || blocks > 1008
        || rate == 0
        || rate > cap
        || cap > 2_100_000_000_000_000
        || !policy["require_estimate"].is_boolean()
        || fee["source"]
            != if electrum {
                "electrum_fee_quote"
            } else {
                "core_fee_policy_hint"
            }
        || fee["requested_blocks"] != policy["target_blocks"]
        || fee["tip_hash"] != target["tip_hash"]
        || fee["tip_height"] != target["tip_height"]
        || fee["tip_mtp"] != target["mtp"]
        || fee["tip_chainwork"] != target["tip_chainwork"]
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ]
        .iter()
        .any(|k| fee[k] != false)
        || fee["estimate"].is_null() && policy["require_estimate"] == true
    {
        return Err(invalid());
    }
    if !electrum {
        for key in minimum_keys {
            let amount = number(&fee[key])?;
            if amount > cap {
                return Err(invalid());
            }
            rate = rate.max(amount);
        }
    }
    if !fee["estimate"].is_null() {
        let estimate = &fee["estimate"];
        fields(estimate, &["blocks", "sat_per_kvb"])?;
        let count = number(&estimate["blocks"])?;
        let amount = number(&estimate["sat_per_kvb"])?;
        if count == 0 || count > blocks || amount == 0 || amount > cap {
            return Err(invalid());
        }
        rate = rate.max(amount);
    }
    let required =
        (u128::from(rate) * u128::from(number(&value["plan"]["max_vsize"])?)).div_ceil(1000);
    if number(&value["effective_sat_per_kvb"])? != rate
        || u128::from(number(&value["required_fee_sat"])?) != required
        || u128::from(number(&record["fee_sat"])?) < required
    {
        return Err(invalid());
    }
    Ok(())
}

const REVIEW_FIELDS: [&str; 12] = [
    "kind",
    "trade_id",
    "agreement_id",
    "local_author_pubkey",
    "journal_revision",
    "writer_epoch",
    "origin",
    "state_digest",
    "nonce",
    "assessment",
    "reviewed_at_utc",
    "expires_at_utc",
];
fn review_binding(
    review: &Value,
    snapshot: &Value,
    revision: u64,
    epoch: u64,
    source: &Source<'_>,
    record: &Value,
) -> Result<(), JsValue> {
    if review["trade_id"] != snapshot["trade_id"]
        || review["agreement_id"] != snapshot["agreement_id"]
        || review["local_author_pubkey"] != source.actor
        || counter(&review["journal_revision"])? >= revision
        || counter(&review["writer_epoch"])? > epoch
        || !review["origin"].is_null() && review["origin"] != source.origin
        || review["reviewed_at_utc"] != record["plan"]["prepared_at_utc"]
        || review["expires_at_utc"] != record["plan"]["expires_at_utc"]
    {
        return Err(invalid());
    }
    hash(&review["state_digest"])?;
    hash(&review["nonce"])?;
    signed_record(source, record)?;
    assessment(&review["assessment"], record, source.node_version)
}
pub(super) fn validate_history<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
    initiator: bool,
) -> Result<HistorySummary<'a>, JsValue> {
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
    let revision_number = counter(&json!(revision))?;
    let epoch_number = counter(&json!(epoch))?;
    let role = if initiator {
        "Initiator"
    } else {
        "Participant"
    };
    let prefix = if initiator {
        "initiator"
    } else {
        "participant"
    };
    let source = source(snapshot, initiator)?;
    let private = &snapshot["private_material"];
    let names = [
        format!("{prefix}_redeems"),
        format!("{prefix}_redeem_attempts"),
        format!("{prefix}_redeem_deliveries"),
    ];
    for key in private.as_object().ok_or_else(invalid)?.keys() {
        if (key.starts_with("initiator_redeem") || key.starts_with("participant_redeem"))
            && !names.contains(key)
        {
            return Err(invalid());
        }
    }
    if snapshot["runtime"]
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .any(|k| k.starts_with("initiator_redeem") || k.starts_with("participant_redeem"))
    {
        return Err(invalid());
    }
    let candidates = entries(&private[&names[0]])?;
    let mut contexts = BTreeMap::new();
    let mut prior = 0;
    for candidate in candidates {
        fields(candidate, &["review", "context", "record"])?;
        let review = &candidate["review"];
        fields(review, &REVIEW_FIELDS)?;
        review_binding(
            review,
            snapshot,
            revision_number,
            epoch_number,
            &source,
            &candidate["record"],
        )?;
        let current = counter(&review["journal_revision"])?;
        let context = text(&candidate["context"])?;
        if review["kind"] != format!("purity-browser-{prefix}-redeem-stage-v1")
            || current <= prior
            || digest(&format!("Purity/Browser{role}RedeemStage/v1"), review)? != context
            || contexts.insert(context.to_owned(), candidate).is_some()
        {
            return Err(invalid());
        }
        prior = current;
    }
    let mut attempts = BTreeMap::new();
    prior = 0;
    if let Some(values) = private.get(&names[1]) {
        for attempt in entries(values)? {
            fields(attempt, &["body", "context"])?;
            let body = &attempt["body"];
            let mut keys = REVIEW_FIELDS.to_vec();
            keys.extend(["candidate_context", "record", "max_fee_sat"]);
            fields(body, &keys)?;
            let candidate = contexts
                .get(text(&body["candidate_context"])?)
                .ok_or_else(invalid)?;
            review_binding(
                body,
                snapshot,
                revision_number,
                epoch_number,
                &source,
                &body["record"],
            )?;
            let current = counter(&body["journal_revision"])?;
            let record = &body["record"];
            let context = text(&attempt["context"])?;
            if body["kind"] != format!("purity-browser-{prefix}-redeem-dispatch-v1")
                || current <= prior
                || current <= counter(&candidate["review"]["journal_revision"])?
                || ["signed_tx_hex", "txid", "wtxid"]
                    .iter()
                    .any(|k| record[k] != candidate["record"][k])
                || number(&record["fee_sat"])? > number(&body["max_fee_sat"])?
                || digest(&format!("Purity/Browser{role}RedeemDispatch/v1"), body)? != context
                || attempts.insert(context.to_owned(), body).is_some()
            {
                return Err(invalid());
            }
            prior = current;
        }
    }
    let mut deliveries = BTreeSet::new();
    if let Some(values) = private.get(&names[2]) {
        let values = entries(values)?;
        if values.len() > attempts.len() {
            return Err(invalid());
        }
        for delivery in values {
            fields(delivery, &["attempt_context", "observed_at_utc", "result"])?;
            let context = text(&delivery["attempt_context"])?;
            let attempt = attempts.get(context).ok_or_else(invalid)?;
            let result = &delivery["result"];
            let state = text(&result["state"])?;
            fields(
                result,
                if state == "rejected" {
                    &["state", "txid", "code"]
                } else {
                    &["state", "txid"]
                },
            )?;
            if !matches!(state, "accepted" | "rejected" | "unknown")
                || result["txid"] != attempt["record"]["txid"]
                || number(&delivery["observed_at_utc"])? < number(&attempt["reviewed_at_utc"])?
                || state == "rejected"
                    && result["code"]
                        .as_i64()
                        .is_none_or(|n| n.unsigned_abs() > 9_007_199_254_740_991)
                || !deliveries.insert(context.to_owned())
            {
                return Err(invalid());
            }
        }
    }
    let summary = json!({"format":"purity-browser-native-public-redeem-history-v1","role":role,"trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":source.actor,"journal_revision":revision,"writer_epoch":epoch,"candidate_count":contexts.len().to_string(),"attempt_count":attempts.len().to_string(),"delivery_count":deliveries.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPublicRedeemHistory/v1",
        "history_digest",
        json!({"role":role,"journal_revision":revision,"writer_epoch":epoch}),
    ))
}

#[wasm_bindgen]
pub fn validate_browser_initiator_redeem_history(
    snapshot_json: &str,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<String, JsValue> {
    validate_history(
        HistoryInput::Raw(snapshot_json),
        journal_revision,
        writer_epoch,
        true,
    )?
    .finish(invalid)
}
#[wasm_bindgen]
pub fn validate_browser_participant_redeem_history(
    snapshot_json: &str,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<String, JsValue> {
    validate_history(
        HistoryInput::Raw(snapshot_json),
        journal_revision,
        writer_epoch,
        false,
    )?
    .finish(invalid)
}
