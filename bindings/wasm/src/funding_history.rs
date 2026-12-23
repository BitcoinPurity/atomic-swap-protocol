use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    recovery_authorization::{counter, fields, hash, number},
    refund_history::Source,
};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native ordinary funding history")
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn assessment(
    src: &Source<'_>,
    a: &Value,
    used_at: u64,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<(), JsValue> {
    fields(
        a,
        &[
            "review",
            "node_hint",
            "fee_policy",
            "effective_sat_per_kvb",
            "required_fee_sat",
            "checked_at_utc",
            "expires_at_utc",
            "funds_authorized",
            "broadcast_authorized",
        ],
    )?;
    let r = &a["review"];
    crate::funding::historical_review_with_agreements(
        src.context,
        src.request,
        src.actor,
        r,
        agreements,
    )?;
    let checked = number(&a["checked_at_utc"])?;
    let expires = number(&a["expires_at_utc"])?;
    if a["funds_authorized"] != false
        || a["broadcast_authorized"] != false
        || number(&r["checked_at_utc"])? < number(&json!(src.at))?
        || checked < number(&r["checked_at_utc"])?
        || checked > used_at
        || used_at > expires
        || a["expires_at_utc"] != r["expires_at_utc"]
    {
        return Err(invalid());
    }
    let p = &a["fee_policy"];
    fields(
        p,
        &[
            "target_blocks",
            "min_sat_per_kvb",
            "max_sat_per_kvb",
            "require_estimate",
        ],
    )?;
    let target = number(&p["target_blocks"])?;
    let mut rate = number(&p["min_sat_per_kvb"])?;
    let cap = number(&p["max_sat_per_kvb"])?;
    if target == 0
        || target > 1008
        || rate == 0
        || rate > cap
        || cap > 2_100_000_000_000_000
        || !p["require_estimate"].is_boolean()
    {
        return Err(invalid());
    }
    let hint = &a["node_hint"];
    fields(
        hint,
        &[
            "source",
            "txid",
            "wtxid",
            "vsize",
            "fee_sat",
            "tip_hash",
            "tip_height",
            "tip_chainwork",
            "requested_blocks",
            "estimate",
            "mempool_acceptance",
            "funds_authorized",
            "broadcast_authorized",
        ],
    )?;
    let tip = &r[src.frozen["leg"].as_str().ok_or_else(invalid)?];
    let electrum = r["inputs"][0]["source"] == "electrum";
    let (source, acceptance) = if electrum {
        ("electrum_fee_policy", "not_requested")
    } else {
        ("core_policy_hint", "allowed")
    };
    if hint["source"] != source
        || hint["mempool_acceptance"] != acceptance
        || hint["funds_authorized"] != false
        || hint["broadcast_authorized"] != false
        || ["txid", "wtxid", "vsize", "fee_sat"]
            .iter()
            .any(|k| hint[k] != r[k])
        || hint["tip_hash"] != tip["tip_hash"]
        || hint["tip_height"] != tip["height"]
        || hint["tip_chainwork"] != tip["chainwork"]
        || hint["requested_blocks"] != p["target_blocks"]
    {
        return Err(invalid());
    }
    if hint["estimate"].is_null() {
        if p["require_estimate"] == true {
            return Err(invalid());
        }
    } else {
        fields(&hint["estimate"], &["blocks", "sat_per_kvb"])?;
        let blocks = number(&hint["estimate"]["blocks"])?;
        let estimate = number(&hint["estimate"]["sat_per_kvb"])?;
        if blocks == 0 || blocks > target || estimate == 0 || estimate > cap {
            return Err(invalid());
        }
        rate = rate.max(estimate);
    }
    let size = number(&r["vsize"])?;
    let fee = number(&r["fee_sat"])?;
    let required = (u128::from(rate) * u128::from(size)).div_ceil(1000);
    if size == 0
        || size > 400_000
        || fee == 0
        || fee > 2_100_000_000_000_000
        || number(&a["effective_sat_per_kvb"])? != rate
        || u128::from(number(&a["required_fee_sat"])?) != required
        || u128::from(fee) < required
    {
        return Err(invalid());
    }
    Ok(())
}
#[wasm_bindgen]
pub fn validate_browser_funding_history(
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
    validate_with_agreements(input, revision, epoch, None)
}
pub(super) fn validate_with_agreements<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<HistorySummary<'a>, JsValue> {
    let rev = counter(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
    let src = crate::refund_history::source_with_agreements(snapshot, rev, ep, false, agreements)?;
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    fields(
        src.frozen,
        &[
            "format",
            "trade_id",
            "agreement_id",
            "accept_event_id",
            "local_author_pubkey",
            "leg",
            "chain_profile",
            "request_json",
            "signed_tx_hex",
            "txid",
            "wtxid",
            "review",
            "frozen_at_utc",
            "funds_authorized",
            "broadcast_authorized",
        ],
    )?;
    if src.frozen["format"] != "purity-browser-frozen-funding-v1"
        || src.frozen["review"]["checked_at_utc"] != src.frozen["frozen_at_utc"]
    {
        return Err(invalid());
    }
    crate::funding::historical_review_with_agreements(
        src.context,
        src.request,
        src.actor,
        &src.frozen["review"],
        agreements,
    )?;
    for (section, place) in [(snapshot, 0), (private, 1), (runtime, 2)] {
        for key in section.as_object().ok_or_else(invalid)?.keys() {
            if (key == "queued_funding" || key.starts_with("funding_attempt_")) && place != 1
                || key == "funding_deliveries" && place != 2
            {
                return Err(invalid());
            }
        }
    }
    let keys: Vec<_> = private
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .filter(|k| k.starts_with("funding_attempt_"))
        .collect();
    if keys.len() > 64
        || keys
            .iter()
            .any(|key| !(1..=keys.len()).any(|i| **key == format!("funding_attempt_{i}")))
    {
        return Err(invalid());
    }
    let actions: Vec<_> = snapshot["outbox"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|a| a["kind"] == "BROADCAST_FUNDING")
        .collect();
    let queue = private.get("queued_funding");
    if let Some(q) = queue {
        fields(
            q,
            &[
                "format",
                "action_id",
                "writer_epoch",
                "queued_at_utc",
                "assessment",
            ],
        )?;
        let id = format!(
            "funding:{}",
            src.frozen["txid"].as_str().ok_or_else(invalid)?
        );
        let at = number(&q["queued_at_utc"])?;
        if q["format"] != "purity-browser-funding-queue-v1"
            || q["action_id"] != id
            || counter(&q["writer_epoch"])? > ep
            || at < number(&json!(src.at))?
            || actions.len() != 1
        {
            return Err(invalid());
        }
        let action = actions[0];
        fields(action, &["action_id", "kind", "payload", "acknowledged"])?;
        if action["action_id"] != id
            || action["acknowledged"] != false
            || action["payload"]
                != json!({"type":"BROADCAST_FUNDING","txid":src.frozen["txid"],"raw_hex":src.frozen["signed_tx_hex"]})
        {
            return Err(invalid());
        }
        assessment(&src, &q["assessment"], at, agreements)?;
        for i in 1..=keys.len() {
            let attempt = &private[format!("funding_attempt_{i}")];
            fields(
                attempt,
                &[
                    "format",
                    "index",
                    "action_id",
                    "writer_epoch",
                    "attempted_at_utc",
                    "assessment",
                ],
            )?;
            let attempted = number(&attempt["attempted_at_utc"])?;
            if attempt["format"] != "purity-browser-funding-attempt-v1"
                || number(&attempt["index"])? != i as u64
                || attempt["action_id"] != id
                || counter(&attempt["writer_epoch"])? > ep
                || attempted < at
            {
                return Err(invalid());
            }
            assessment(&src, &attempt["assessment"], attempted, agreements)?;
        }
    } else if !actions.is_empty() || !keys.is_empty() || runtime.get("funding_deliveries").is_some()
    {
        return Err(invalid());
    }
    let deliveries = if let Some(d) = runtime.get("funding_deliveries") {
        d.as_array().ok_or_else(invalid)?.as_slice()
    } else {
        &[]
    };
    if deliveries.len() > keys.len() {
        return Err(invalid());
    }
    for (i, d) in deliveries.iter().enumerate() {
        fields(d, &["index", "observed_at_utc", "result"])?;
        let result = &d["result"];
        let state = result["state"].as_str().ok_or_else(invalid)?;
        fields(
            result,
            if state == "rejected" {
                &["state", "txid", "code"]
            } else {
                &["state", "txid"]
            },
        )?;
        hash(&result["txid"])?;
        if number(&d["index"])? != (i + 1) as u64
            || number(&d["observed_at_utc"])?
                < number(&private[format!("funding_attempt_{}", i + 1)]["attempted_at_utc"])?
            || result["txid"] != src.frozen["txid"]
            || !matches!(state, "accepted" | "rejected" | "unknown")
            || state == "rejected"
                && !result["code"]
                    .as_i64()
                    .is_some_and(|n| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&n))
        {
            return Err(invalid());
        }
    }
    let summary = json!({"format":"purity-browser-native-funding-history-v1","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":src.actor,"role":snapshot["state"]["role"],"leg":src.frozen["leg"],"journal_revision":revision,"writer_epoch":epoch,"frozen_count":"1","queue_count":if queue.is_some(){"1"}else{"0"},"attempt_count":keys.len().to_string(),"delivery_count":deliveries.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserFundingHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
