use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    recovery_authorization::{counter, fields, hash, number},
    refund_history::{source, Source},
    reveal::{historical_plan, validate_browser_reveal_exposure},
};
use bitcoin::hashes::{sha256, Hash};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native first reveal history")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(s: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(s);
    purity_wire::parse_archive_strict(s.as_bytes()).map_err(|_| invalid())
}
fn signature_context(src: &Source<'_>, value: &Value) -> Result<(), JsValue> {
    let context = parse(text(&value["signed_context_json"])?)?;
    let base = parse(src.context)?;
    fields(
        &context,
        &["order", "take", "accept", "asset_limits", "now_utc"],
    )?;
    if ["order", "take", "accept", "asset_limits"]
        .iter()
        .any(|k| context[k] != base[k])
        || number(&context["now_utc"])? < number(&base["now_utc"])?
        || number(&context["now_utc"])? < number(&json!(src.at))?
    {
        return Err(invalid());
    }
    Ok(())
}
fn signature(src: &Source<'_>, value: &Value, marker: &Value) -> Result<(), JsValue> {
    signature_context(src, value)?;
    let mut copy = marker.clone();
    copy["signature_record"] = value.clone();
    copy["marked_at_utc"] = value["signature_checked_at_utc"].clone();
    if parse(&validate_browser_reveal_exposure(
        text(&value["signed_context_json"])?,
        src.request,
        src.actor,
        src.at,
        &copy.to_string(),
    )?)? != copy
    {
        return Err(invalid());
    }
    Ok(())
}
fn policy(value: &Value) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "first_fee",
            "second_fee",
            "first_node_version",
            "second_node_version",
            "require_full_rbf",
        ],
    )?;
    if !value["require_full_rbf"].is_boolean() {
        return Err(invalid());
    }
    if value["first_node_version"].is_null() || value["second_node_version"].is_null() {
        return if value["first_node_version"] == Value::Null
            && value["second_node_version"] == Value::Null
            && value["require_full_rbf"] == false
        {
            Ok(())
        } else {
            Err(invalid())
        };
    }
    for name in ["first_node_version", "second_node_version"] {
        let n = number(&value[name])?;
        if n == 0 || n > u64::from(u32::MAX) {
            return Err(invalid());
        }
    }
    Ok(())
}
fn fee(
    hint: &Value,
    policy: &Value,
    leg: &Value,
    size: &Value,
    budget: &Value,
    indexed: bool,
) -> Result<(u64, u64), JsValue> {
    fields(
        policy,
        &[
            "target_blocks",
            "min_sat_per_kvb",
            "max_sat_per_kvb",
            "require_estimate",
        ],
    )?;
    let mut keys = vec![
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
    let minimums = ["mempool_min_sat_per_kvb", "relay_min_sat_per_kvb"];
    if !indexed {
        keys.extend(minimums);
    }
    fields(hint, &keys)?;
    let target = number(&policy["target_blocks"])?;
    let mut rate = number(&policy["min_sat_per_kvb"])?;
    let cap = number(&policy["max_sat_per_kvb"])?;
    let size = number(size)?;
    hash(&hint["tip_hash"])?;
    hash(&hint["tip_chainwork"])?;
    if target == 0
        || target > 1008
        || rate == 0
        || rate > cap
        || cap > 2_100_000_000_000_000
        || size == 0
        || size > 400000
        || !policy["require_estimate"].is_boolean()
        || hint["source"]
            != if indexed {
                "electrum_fee_quote"
            } else {
                "core_fee_policy_hint"
            }
        || hint["requested_blocks"] != policy["target_blocks"]
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ]
        .iter()
        .any(|k| hint[k] != false)
        || ["tip_hash", "tip_height", "tip_chainwork"]
            .iter()
            .any(|k| hint[k] != leg[k])
        || hint["tip_mtp"] != leg["mtp"]
    {
        return Err(invalid());
    }
    if !indexed {
        for k in minimums {
            let n = number(&hint[k])?;
            if n > cap {
                return Err(invalid());
            }
            rate = rate.max(n);
        }
    }
    let estimate = &hint["estimate"];
    if estimate.is_null() {
        if policy["require_estimate"] == true {
            return Err(invalid());
        }
    } else {
        fields(estimate, &["blocks", "sat_per_kvb"])?;
        let blocks = number(&estimate["blocks"])?;
        let n = number(&estimate["sat_per_kvb"])?;
        if blocks == 0 || blocks > target || n == 0 || n > cap {
            return Err(invalid());
        }
        rate = rate.max(n);
    }
    let required = (u128::from(size) * u128::from(rate)).div_ceil(1000);
    if required > u128::from(number(budget)?) {
        return Err(invalid());
    }
    Ok((rate, required.try_into().map_err(|_| invalid())?))
}
fn outpoint(hint: &Value, leg: &Value, policy: &Value, name: &str) -> Result<(), JsValue> {
    let version = &policy[format!("{name}_node_version")];
    let indexed = version.is_null();
    let mut keys = vec![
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
    if !indexed {
        keys.extend(["mempool_sequence", "rbf", "mempool_utxo", "spend"]);
    }
    fields(hint, &keys)?;
    let expected = json!({"amount_sat":leg["amount_sat"],"script_pubkey":leg["script_pubkey"],"confirmations":leg["confirmations"],"coinbase":false});
    if hint["source"]
        != if indexed {
            "electrum_outpoint_hint"
        } else {
            "core_outpoint_hint"
        }
        || hint["txid"] != leg["funding_txid"]
        || hint["vout"] != leg["funding_vout"]
        || ["tip_hash", "tip_height", "tip_chainwork"]
            .iter()
            .any(|k| hint[k] != leg[k])
        || hint["tip_mtp"] != leg["mtp"]
        || &hint["node_version"] != version
        || hint["chain_utxo"] != expected
        || hint["funds_authorized"] != false
        || hint["broadcast_authorized"] != false
        || !indexed
            && (number(&hint["mempool_sequence"])? == 0
                || hint["mempool_utxo"] != expected
                || !hint["spend"].is_null()
                || !matches!(hint["rbf"].as_str(), Some("always" | "unknown"))
                || policy["require_full_rbf"] == true && hint["rbf"] != "always")
    {
        return Err(invalid());
    }
    Ok(())
}
fn preparation(
    src: &Source<'_>,
    prep: &Value,
    policy_value: &Value,
    marker: &Value,
) -> Result<(), JsValue> {
    checked_preparation(prep, policy_value, |signed| signature(src, signed, marker))
}
fn checked_preparation(
    prep: &Value,
    policy_value: &Value,
    check_signature: impl FnOnce(&Value) -> Result<(), JsValue>,
) -> Result<(), JsValue> {
    fields(
        prep,
        &[
            "format",
            "signature",
            "initial_node_hint",
            "final_node_hint",
            "fee_policy",
            "fee_vsize_limit",
            "effective_sat_per_kvb",
            "required_fee_sat",
            "checked_at_utc",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ],
    )?;
    policy(policy_value)?;
    let s = &prep["signature"];
    check_signature(s)?;
    if prep["format"] != "purity-browser-checked-reveal-preparation-v1"
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ]
        .iter()
        .any(|k| prep[k] != false)
        || prep["checked_at_utc"] != s["signature_checked_at_utc"]
        || prep["fee_policy"] != policy_value["second_fee"]
        || prep["fee_vsize_limit"] != s["max_vsize"]
    {
        return Err(invalid());
    }
    for key in ["initial_node_hint", "final_node_hint"] {
        let (rate, required) = fee(
            &prep[key],
            &policy_value["second_fee"],
            &s["risk"]["second"],
            &s["max_vsize"],
            &s["fee_sat"],
            policy_value["second_node_version"].is_null(),
        )?;
        if key == "final_node_hint"
            && (number(&prep["effective_sat_per_kvb"])? != rate
                || number(&prep["required_fee_sat"])? != required)
        {
            return Err(invalid());
        }
    }
    Ok(())
}
fn notice(snapshot: &Value, signed: &Value) -> Result<(), JsValue> {
    if let Some(saved) = snapshot["private_material"].get("private_peer_funding_notice") {
        let request = parse(text(&signed["risk_request_json"])?)?;
        if parse(text(&saved["inner_event_json"])?)? != request["second_notice"] {
            return Err(invalid());
        }
    }
    Ok(())
}
#[wasm_bindgen]
pub fn validate_browser_first_reveal_history(
    snapshot_json: &str,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<String, JsValue> {
    validate_history(
        HistoryInput::Raw(snapshot_json),
        journal_revision,
        writer_epoch,
    )?
    .finish(invalid)
}
pub(super) fn validate_history<'a>(
    input: HistoryInput<'a>,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<HistorySummary<'a>, JsValue> {
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
    let revision = counter(&json!(journal_revision))?;
    let epoch = counter(&json!(writer_epoch))?;
    let src = source(snapshot, revision, epoch, false)?;
    if snapshot["state"]["role"] != "Initiator"
        || snapshot["state"]["secret_exposure_possible"] != true
    {
        return Err(invalid());
    }
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    let keys: Vec<_> = private.as_object().ok_or_else(invalid)?.keys().collect();
    for k in &keys {
        if k.starts_with("first_reveal") && *k != "first_reveal_exposure"
            || k.starts_with("queued_first_redeem") && *k != "queued_first_redeem"
            || k.starts_with("first_redeem") && !k.starts_with("first_redeem_attempt_")
        {
            return Err(invalid());
        }
    }
    if runtime.as_object().ok_or_else(invalid)?.keys().any(|k| {
        k.starts_with("first_reveal")
            || k.starts_with("queued_first_redeem")
            || k.starts_with("first_redeem") && k != "first_redeem_deliveries"
    }) {
        return Err(invalid());
    }
    let envelope = &private["first_reveal_exposure"];
    fields(
        envelope,
        &[
            "format",
            "context_json",
            "record",
            "writer_epoch",
            "base_revision",
            "policy",
            "preparation",
            "first_fee_hint",
            "second_fee_hint",
            "initial_outpoints",
            "final_outpoints",
            "approved_at_utc",
        ],
    )?;
    let marker = &envelope["record"];
    let exposure = historical_plan(
        text(&envelope["context_json"])?,
        src.request,
        src.actor,
        src.at,
        &marker.to_string(),
    )?;
    if exposure.normalized() != marker {
        return Err(invalid());
    }
    let marked = &marker["signature_record"];
    let prep = &envelope["preparation"];
    let local = &envelope["policy"];
    // The verified marker already binds this signature and clock; its original source still needs checking.
    signature_context(&src, marked)?;
    checked_preparation(prep, local, |signed| {
        signature_context(&src, signed)?;
        exposure.validate_initial_signature(signed)
    })?;
    notice(snapshot, marked)?;
    let base_revision = number(&envelope["base_revision"])?;
    let envelope_epoch = counter(&envelope["writer_epoch"])?;
    if envelope["format"] != "purity-browser-first-reveal-exposure-journal-v1"
        || envelope["context_json"] != marked["signed_context_json"]
        || envelope_epoch > epoch
        || base_revision >= revision
        || number(&prep["signature"]["signature_checked_at_utc"])?
            > number(&envelope["approved_at_utc"])?
        || number(&envelope["approved_at_utc"])? > number(&marker["marked_at_utc"])?
    {
        return Err(invalid());
    }
    for key in ["initial_outpoints", "final_outpoints"] {
        fields(&envelope[key], &["first", "second"])?;
    }
    for name in ["first", "second"] {
        let leg = &marked["risk"][name];
        let before = &envelope["initial_outpoints"][name];
        let after = &envelope["final_outpoints"][name];
        outpoint(before, leg, local, name)?;
        outpoint(after, leg, local, name)?;
        if before != after {
            return Err(invalid());
        }
        fee(
            &envelope[format!("{name}_fee_hint")],
            &local[format!("{name}_fee")],
            leg,
            if name == "first" {
                &marked["first_max_vsize"]
            } else {
                &marked["max_vsize"]
            },
            if name == "first" {
                &leg["declared_fee_budget"]
            } else {
                &marked["fee_sat"]
            },
            local[format!("{name}_node_version")].is_null(),
        )?;
    }
    if let Some(secret) = private.get("local_secret") {
        fields(secret, &["secret_hash", "secret_hex"])?;
        hash(&secret["secret_hex"])?;
        let context = parse(src.context)?;
        let raw = hex::decode(text(&secret["secret_hex"])?).map_err(|_| invalid())?;
        if secret["secret_hash"] != context["accept"]["payload"]["settlement"]["secret_hash"]
            || secret["secret_hash"] != sha256::Hash::hash(&raw).to_string()
        {
            return Err(invalid());
        }
    }
    let count = keys
        .iter()
        .filter(|k| k.starts_with("first_redeem_attempt_"))
        .count();
    if count > 64 {
        return Err(invalid());
    }
    let actions: Vec<_> = snapshot["outbox"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|a| a["kind"] == "BROADCAST_REDEEM")
        .collect();
    let mut candidate_count = 0;
    let mut queue_epoch = envelope_epoch;
    if let Some(queue) = private.get("queued_first_redeem") {
        fields(
            queue,
            &["format", "writer_epoch", "queued_at_utc", "record"],
        )?;
        let redeem = &queue["record"];
        if parse(&exposure.validate_redeem(&redeem.to_string())?)? != *redeem {
            return Err(invalid());
        }
        queue_epoch = counter(&queue["writer_epoch"])?;
        let expected = json!({"action_id":format!("redeem:{}",text(&redeem["txid"])?),"kind":"BROADCAST_REDEEM","payload":{"type":"BROADCAST_REDEEM","txid":redeem["txid"],"raw_hex":redeem["signed_tx_hex"]},"acknowledged":false});
        if queue["format"] != "purity-browser-first-redeem-queue-v1"
            || queue_epoch < envelope_epoch
            || queue_epoch > epoch
            || number(&queue["queued_at_utc"])? < number(&redeem["assembled_at_utc"])?
            || number(&queue["queued_at_utc"])? > number(&marked["risk"]["expires_at_utc"])?
            || actions.len() != 1
            || *actions[0] != expected
        {
            return Err(invalid());
        }
        candidate_count = 1;
    } else if !actions.is_empty() || count != 0 || runtime.get("first_redeem_deliveries").is_some()
    {
        return Err(invalid());
    }
    let redeem = &private["queued_first_redeem"]["record"];
    let mut prior_revision = base_revision;
    let mut prior_epoch = queue_epoch;
    let mut prior_time = if candidate_count == 1 {
        number(&private["queued_first_redeem"]["queued_at_utc"])?
    } else {
        number(&marker["marked_at_utc"])?
    };
    for i in 1..=count {
        let attempt = &private[format!("first_redeem_attempt_{i}")];
        fields(
            attempt,
            &[
                "format",
                "index",
                "action_id",
                "writer_epoch",
                "base_revision",
                "attempted_at_utc",
                "preparation",
                "policy",
                "outpoints",
                "first_fee_hint",
            ],
        )?;
        let prep = &attempt["preparation"];
        let local = &attempt["policy"];
        if count > 1 && local["first_node_version"].is_null() {
            return Err(invalid());
        }
        let signed = &prep["signature"];
        let risk = &signed["risk"];
        preparation(&src, prep, local, marker)?;
        notice(snapshot, signed)?;
        let current_revision = number(&attempt["base_revision"])?;
        let current_epoch = counter(&attempt["writer_epoch"])?;
        let attempted = number(&attempt["attempted_at_utc"])?;
        if attempt["format"] != "purity-browser-first-redeem-attempt-v1"
            || number(&attempt["index"])? != i as u64
            || attempt["action_id"] != format!("redeem:{}", text(&redeem["txid"])?)
            || current_revision <= prior_revision
            || current_revision >= revision
            || current_epoch < prior_epoch
            || current_epoch > epoch
            || attempted < prior_time
            || attempted < number(&redeem["assembled_at_utc"])?
            || attempted < number(&prep["checked_at_utc"])?
            || attempted < number(&risk["utc_lower"])?
            || attempted > number(&risk["utc_upper"])?
            || attempted > number(&risk["expires_at_utc"])?
            || [
                "template",
                "signature_hex",
                "spend_request_json",
                "local_author_pubkey",
                "fee_sat",
                "vsize",
                "max_vsize",
                "first_max_vsize",
            ]
            .iter()
            .any(|k| signed[k] != marked[k])
        {
            return Err(invalid());
        }
        fields(&attempt["outpoints"], &["first", "second"])?;
        for name in ["first", "second"] {
            let leg = &risk[name];
            let original = &marked["risk"][name];
            if [
                "chain_profile",
                "funding_txid",
                "funding_vout",
                "amount_sat",
                "script_pubkey",
            ]
            .iter()
            .any(|k| leg[k] != original[k])
            {
                return Err(invalid());
            }
            outpoint(&attempt["outpoints"][name], leg, local, name)?;
        }
        fee(
            &attempt["first_fee_hint"],
            &local["first_fee"],
            &risk["first"],
            &signed["first_max_vsize"],
            &risk["first"]["declared_fee_budget"],
            local["first_node_version"].is_null(),
        )?;
        prior_revision = current_revision;
        prior_epoch = current_epoch;
        prior_time = attempted;
    }
    let empty = json!([]);
    let deliveries = runtime
        .get("first_redeem_deliveries")
        .unwrap_or(&empty)
        .as_array()
        .ok_or_else(invalid)?;
    if deliveries.len() > count {
        return Err(invalid());
    }
    let mut prior_time = 0;
    for (index, delivery) in deliveries.iter().enumerate() {
        fields(delivery, &["index", "observed_at_utc", "result"])?;
        let i = index + 1;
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
        let observed = number(&delivery["observed_at_utc"])?;
        if number(&delivery["index"])? != i as u64
            || !matches!(state, "accepted" | "rejected" | "unknown")
            || result["txid"] != redeem["txid"]
            || observed < prior_time
            || observed < number(&private[format!("first_redeem_attempt_{i}")]["attempted_at_utc"])?
            || state == "rejected"
                && result["code"]
                    .as_i64()
                    .is_none_or(|n| n.unsigned_abs() > 9_007_199_254_740_991)
        {
            return Err(invalid());
        }
        prior_time = observed;
    }
    let summary = json!({"format":"purity-browser-native-first-reveal-history-v1","role":"Initiator","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":src.actor,"journal_revision":journal_revision,"writer_epoch":writer_epoch,"marker_count":"1","candidate_count":candidate_count.to_string(),"attempt_count":count.to_string(),"delivery_count":deliveries.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserFirstRevealHistory/v1",
        "history_digest",
        json!({"journal_revision":journal_revision,"writer_epoch":writer_epoch}),
    ))
}
