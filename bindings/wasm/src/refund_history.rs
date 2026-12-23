use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    funding::validate_frozen_browser_funding_with_agreements,
    recovery_authorization::{counter, fields, hash, number},
    refund::validate_browser_refund_record,
    state::BrowserSwapState,
    transactions::{build_swap_spend, transaction},
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native refund history")
}
fn text(value: &Value) -> Result<&str, JsValue> {
    value.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn digest(tag: &str, value: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, value).map_err(|_| invalid())
}
fn entries(value: &Value, limit: usize) -> Result<&Vec<Value>, JsValue> {
    let a = value.as_array().ok_or_else(invalid)?;
    if a.is_empty() || a.len() > limit {
        return Err(invalid());
    }
    Ok(a)
}
pub(super) struct Source<'a> {
    pub(super) context: &'a str,
    pub(super) actor: &'a str,
    pub(super) request: &'a str,
    pub(super) at: &'a str,
    pub(super) frozen: &'a Value,
    origin: &'a Value,
    chain: &'static str,
    version: &'static str,
}
pub(super) fn source(
    snapshot: &Value,
    revision: u64,
    epoch: u64,
    require_origin: bool,
) -> Result<Source<'_>, JsValue> {
    source_with_agreements(snapshot, revision, epoch, require_origin, None)
}
pub(super) fn source_with_agreements<'a>(
    snapshot: &'a Value,
    revision: u64,
    epoch: u64,
    require_origin: bool,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<Source<'a>, JsValue> {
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
    let control = BrowserSwapState::recover_with_agreements(
        context,
        actor,
        &runtime["control"].to_string(),
        agreements,
    )?;
    let meta = parse(&control.snapshot())?;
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
    if meta["trade_id"] != snapshot["trade_id"]
        || meta["agreement_id"] != snapshot["agreement_id"]
        || meta["state"]["role"] != state["role"]
    {
        return Err(invalid());
    }
    for (k, v) in state.as_object().ok_or_else(invalid)? {
        if k != "role" && !v.is_boolean()
            || k != "recovery_only" && runtime["control"]["state"][k] != *v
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
    {
        return Err(invalid());
    }
    let origin = &private["recovery_origin"];
    if require_origin || !origin.is_null() {
        fields(
            origin,
            &["format", "source_revision", "source_epoch", "state_digest"],
        )?;
        hash(&origin["state_digest"])?;
        let origin_revision = number(&origin["source_revision"])?;
        if origin["format"] != "purity-browser-recovery-origin-v1"
            || origin_revision >= revision
            || counter(&origin["source_epoch"])? > epoch
        {
            return Err(invalid());
        }
        if origin_revision == 0 {
            let history = entries(&private["recovery_authorizations"], 128)?;
            let mut found = false;
            for record in history {
                if record["body"]["origin"] != *origin {
                    continue;
                }
                let resume = record["body"]["kind"] == "browser-watch-resume-authorization-v1";
                let review = if resume {
                    &record["body"]["watch_review"]["review"]
                } else {
                    &record["body"]["review"]
                };
                if review["format"] != "purity-browser-unfunded-recovery-review-v1" {
                    continue;
                }
                let checked = if resume {
                    crate::watch_authorization::validate(context, actor, &record.to_string())?
                } else {
                    crate::recovery_authorization::validate(context, actor, &record.to_string())?
                };
                if checked != *record
                    || counter(&review["journal_revision"])? >= revision
                    || counter(&review["writer_epoch"])? > epoch
                {
                    return Err(invalid());
                }
                found = true;
            }
            if !found {
                return Err(invalid());
            }
        }
    }
    let frozen = &private["frozen_funding"];
    let request = text(&frozen["request_json"])?;
    let at = text(&frozen["frozen_at_utc"])?;
    let checked = parse(&validate_frozen_browser_funding_with_agreements(
        context, request, actor, at, agreements,
    )?)?;
    if checked
        .as_object()
        .ok_or_else(invalid)?
        .iter()
        .any(|(k, v)| frozen[k] != *v)
        || frozen["trade_id"] != snapshot["trade_id"]
        || frozen["agreement_id"] != snapshot["agreement_id"]
        || frozen["leg"]
            != if state["role"] == "Initiator" {
                "first"
            } else {
                "second"
            }
    {
        return Err(invalid());
    }
    let requested = parse(request)?;
    let pair = json!([
        requested["funding"]["initiator_ready"],
        requested["funding"]["participant_ready"]
    ]);
    let local = if state["role"] == "Initiator" { 0 } else { 1 };
    if parse(text(&runtime["local_ready_json"])?)? != pair[local]
        || parse(text(&runtime["peer_ready_json"])?)? != pair[1 - local]
    {
        return Err(invalid());
    }
    let ctx = parse(context)?;
    let limits = &ctx["asset_limits"];
    let (chain, version) = if frozen["chain_profile"] == limits["quote_chain_profile"] {
        ("bitcoin", "310100")
    } else if frozen["chain_profile"] == limits["base_chain_profile"] {
        ("purity", "290400")
    } else {
        return Err(invalid());
    };
    Ok(Source {
        context,
        actor,
        request,
        at,
        frozen,
        origin,
        chain,
        version,
    })
}
fn record(source: &Source<'_>, value: &Value) -> Result<(), JsValue> {
    observation(source, &value["funding_observation"])?;
    if parse(&validate_browser_refund_record(
        source.context,
        source.request,
        source.actor,
        source.at,
        &value.to_string(),
    )?)? != *value
    {
        return Err(invalid());
    }
    Ok(())
}
fn observation(source: &Source<'_>, value: &Value) -> Result<(), JsValue> {
    confirmed_observation(source, value, false)
}
fn confirmed_observation(
    source: &Source<'_>,
    value: &Value,
    allow_spent: bool,
) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "accept_event_id",
            "agreement_id",
            "amount_sat",
            "broadcast_authorized",
            "checked_at_utc",
            "expires_at_utc",
            "format",
            "funding",
            "funds_authorized",
            "leg",
            "local_author_pubkey",
            "mempool_status",
            "network",
            "observed_at_utc",
            "profile",
            "script_pubkey",
            "secret_exposure_authorized",
            "source",
            "start_height",
            "status",
            "tip_chainwork",
            "tip_hash",
            "tip_height",
            "trade_id",
            "txid",
            "utxo_status",
            "vout",
            "wtxid",
        ],
    )?;
    hash(&value["tip_hash"])?;
    hash(&value["tip_chainwork"])?;
    let funding = &value["funding"];
    let spent = allow_spent && value["status"] == "confirmed_spent";
    let original = transaction(text(&source.frozen["signed_tx_hex"])?)?;
    let output = original.output.first().ok_or_else(invalid)?;
    let mut keys = vec![
        "amount_sat",
        "chain_status",
        "confirmations",
        "creation_block_hash",
        "creation_height",
        "is_coinbase",
        "script_pubkey",
        "spend",
        "txid",
        "vout",
    ];
    if value["source"] == "electrum" || funding.get("confirmed_wtxid").is_some() {
        keys.push("confirmed_wtxid");
        hash(&funding["confirmed_wtxid"])?;
    }
    fields(funding, &keys)?;
    hash(&funding["creation_block_hash"])?;
    let tip = number(&value["tip_height"])?;
    let creation = number(&funding["creation_height"])?;
    let observed = number(&value["observed_at_utc"])?;
    let checked = number(&value["checked_at_utc"])?;
    let expires = number(&value["expires_at_utc"])?;
    if value["format"] != "purity-browser-funding-observation-v1"
        || !matches!(
            value["source"].as_str(),
            Some("browser_header_proof" | "electrum")
        )
        || value["network"] != "regtest"
        || value["start_height"] != "1"
        || !spent && value["status"] != "confirmed_no_confirmed_spend"
        || value["mempool_status"] != "unknown"
        || value["utxo_status"] != "unknown"
        || value["profile"] != source.frozen["chain_profile"]
        || [
            "trade_id",
            "agreement_id",
            "accept_event_id",
            "local_author_pubkey",
            "leg",
            "txid",
            "wtxid",
        ]
        .iter()
        .any(|k| value[k] != source.frozen[k])
        || value["vout"] != "0"
        || value["amount_sat"] != funding["amount_sat"]
        || value["script_pubkey"] != funding["script_pubkey"]
        || funding["chain_status"] != if spent { "spent" } else { "no_confirmed_spend" }
        || number(&value["amount_sat"])? != output.value.to_sat()
        || value["script_pubkey"] != hex::encode(output.script_pubkey.as_bytes())
        || funding["is_coinbase"] != false
        || !spent && funding["spend"] != Value::Null
        || funding["txid"] != source.frozen["txid"]
        || funding["vout"] != "0"
        || creation == 0
        || creation > tip
        || tip > u64::from(u32::MAX)
        || number(&funding["confirmations"])? != tip - creation + 1
        || value["tip_chainwork"] == "0".repeat(64)
        || observed > checked
        || checked > expires
        || checked < number(&json!(source.at))?
        || observed >= expires
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ]
        .iter()
        .any(|k| value[k] != false)
    {
        return Err(invalid());
    }
    if spent {
        let spend = &funding["spend"];
        fields(spend, &["txid", "block_hash", "height", "confirmations"])?;
        hash(&spend["txid"])?;
        hash(&spend["block_hash"])?;
        let height = number(&spend["height"])?;
        if height < creation || height > tip || number(&spend["confirmations"])? != tip - height + 1
        {
            return Err(invalid());
        }
    }
    Ok(())
}
fn predecessor(value: &Value, kind: &str, context: &str) -> Value {
    json!({"kind":kind,"context":context,"txid":value["txid"],"wtxid":value["wtxid"],"fee_sat":value["fee_sat"],"vsize":value["vsize"],"raw_hex":value["signed_tx_hex"]})
}
fn positive(
    hint: &Value,
    observation: &Value,
    mtp: &Value,
    source: &Source<'_>,
) -> Result<(), JsValue> {
    let electrum = hint["source"] == "electrum_outpoint_hint";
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
    if !electrum {
        keys.extend(["mempool_sequence", "rbf", "mempool_utxo", "spend"]);
    }
    fields(hint, &keys)?;
    let funding = &observation["funding"];
    let utxo = json!({"amount_sat":funding["amount_sat"],"script_pubkey":funding["script_pubkey"],"confirmations":funding["confirmations"],"coinbase":false});
    if hint["txid"] != source.frozen["txid"]
        || hint["vout"] != "0"
        || hint["tip_mtp"] != *mtp
        || hint["chain_utxo"] != utxo
        || ["funds_authorized", "broadcast_authorized"]
            .iter()
            .any(|k| hint[k] != false)
        || ["tip_hash", "tip_height", "tip_chainwork"]
            .iter()
            .any(|k| hint[k] != observation[k])
    {
        return Err(invalid());
    }
    if electrum {
        if !hint["node_version"].is_null() || observation["source"] != "electrum" {
            return Err(invalid());
        }
    } else if hint["source"] != "core_outpoint_hint"
        || hint["node_version"] != source.version
        || !matches!(hint["rbf"].as_str(), Some("always" | "unknown"))
        || number(&hint["mempool_sequence"])? == 0
        || !hint["spend"].is_null()
        || hint["mempool_utxo"] != utxo
    {
        return Err(invalid());
    }
    Ok(())
}

fn unspent_replacement_fee(
    record: &Value,
    previous: &Value,
    increment: &Value,
) -> Result<(), JsValue> {
    let fee = u128::from(number(&record["fee_sat"])?);
    let old_fee = u128::from(number(&previous["fee_sat"])?);
    let size = u128::from(number(&record["vsize"])?);
    let old_size = u128::from(number(&previous["vsize"])?);
    let increment = u128::from(number(increment)?);
    if increment == 0
        || increment > 2_100_000_000_000_000
        || fee < old_fee + increment
        || fee * old_size <= old_fee * size
    {
        return Err(invalid());
    }
    Ok(())
}
fn fee_policy(value: &Value) -> Result<(u64, u64, u64), JsValue> {
    fields(
        value,
        &[
            "target_blocks",
            "min_sat_per_kvb",
            "max_sat_per_kvb",
            "require_estimate",
        ],
    )?;
    let blocks = number(&value["target_blocks"])?;
    let floor = number(&value["min_sat_per_kvb"])?;
    let cap = number(&value["max_sat_per_kvb"])?;
    if blocks == 0
        || blocks > 1008
        || floor == 0
        || floor > cap
        || cap > 2_100_000_000_000_000
        || !value["require_estimate"].is_boolean()
    {
        return Err(invalid());
    }
    Ok((blocks, floor, cap))
}
fn replacement(
    hint: &Value,
    record: &Value,
    source: &Source<'_>,
    previous: &Value,
    package: &Value,
    increment: &Value,
) -> Result<(), JsValue> {
    let observation = &record["funding_observation"];
    let mtp = &record["tip_mtp"];
    let fee = number(&record["fee_sat"])?;
    let size = number(&record["vsize"])?;
    let mut unspent = hint.clone();
    unspent["spend"] = Value::Null;
    unspent["mempool_utxo"] = hint["chain_utxo"].clone();
    positive(&unspent, observation, mtp, source)?;
    if hint["rbf"] != "always"
        || !hint["mempool_utxo"].is_null()
        || hint["spend"]
            != json!({"txid":previous["txid"],"wtxid":previous["wtxid"],"raw_hex":previous["raw_hex"]})
    {
        return Err(invalid());
    }
    fields(
        package,
        &[
            "source",
            "txid",
            "tip_hash",
            "tip_height",
            "tip_mtp",
            "tip_chainwork",
            "node_version",
            "mempool_sequence",
            "rbf",
            "base_fee_sat",
            "package_fee_sat",
            "package_count",
            "funds_authorized",
            "broadcast_authorized",
        ],
    )?;
    let count = number(&package["package_count"])?;
    let total = number(&package["package_fee_sat"])?;
    let inc = number(increment)?;
    let old = number(&previous["fee_sat"])?;
    let old_size = number(&previous["vsize"])?;
    if package["source"] != "core_mempool_package_hint"
        || package["txid"] != previous["txid"]
        || package["rbf"] != "always"
        || package["base_fee_sat"] != previous["fee_sat"]
        || [
            "tip_hash",
            "tip_height",
            "tip_mtp",
            "tip_chainwork",
            "node_version",
            "mempool_sequence",
        ]
        .iter()
        .any(|k| package[k] != hint[k])
        || ["funds_authorized", "broadcast_authorized"]
            .iter()
            .any(|k| package[k] != false)
        || count == 0
        || count > 256
        || total < old
        || total > 2_100_000_000_000_000
        || inc == 0
        || inc > 2_100_000_000_000_000
        || u128::from(fee) < u128::from(total) + u128::from(inc)
        || fee <= old
        || size == 0
        || old_size == 0
        || u128::from(fee) * u128::from(old_size) <= u128::from(old) * u128::from(size)
    {
        return Err(invalid());
    }
    Ok(())
}
fn review_counters(
    value: &Value,
    source: &Source<'_>,
    snapshot: &Value,
    revision: u64,
    epoch: u64,
) -> Result<u64, JsValue> {
    let current = counter(&value["journal_revision"])?;
    let current_epoch = counter(&value["writer_epoch"])?;
    hash(&value["state_digest"])?;
    hash(&value["nonce"])?;
    if value["trade_id"] != snapshot["trade_id"]
        || value["agreement_id"] != snapshot["agreement_id"]
        || value["origin"] != *source.origin
        || current >= revision
        || current_epoch > epoch
        || number(&source.origin["source_revision"])? > current
        || counter(&source.origin["source_epoch"])? > current_epoch
    {
        return Err(invalid());
    }
    Ok(current)
}
fn assessment(value: &Value, source: &Source<'_>) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "record",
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
    let r = &value["record"];
    record(source, r)?;
    let obs = &r["funding_observation"];
    let hint = &value["node_hint"];
    let policy = &value["fee_policy"];
    let (blocks, mut rate, cap) = fee_policy(policy)?;
    let size = number(&r["vsize"])?;
    let fee = number(&r["fee_sat"])?;
    if size == 0
        || size > 400_000
        || fee == 0
        || fee > 2_100_000_000_000_000
        || value["funds_authorized"] != false
        || value["broadcast_authorized"] != false
        || hint["funds_authorized"] != false
        || hint["broadcast_authorized"] != false
        || hint["requested_blocks"] != policy["target_blocks"]
        || ["tip_hash", "tip_height", "tip_chainwork"]
            .iter()
            .any(|k| hint[k] != obs[k])
    {
        return Err(invalid());
    }
    match hint["source"].as_str() {
        Some("core_fee_policy_hint") => {
            fields(
                hint,
                &[
                    "source",
                    "requested_blocks",
                    "tip_hash",
                    "tip_height",
                    "tip_mtp",
                    "tip_chainwork",
                    "mempool_min_sat_per_kvb",
                    "relay_min_sat_per_kvb",
                    "estimate",
                    "funds_authorized",
                    "broadcast_authorized",
                    "secret_exposure_authorized",
                ],
            )?;
            if obs["source"] == "electrum"
                || hint["secret_exposure_authorized"] != false
                || hint["tip_mtp"] != r["tip_mtp"]
            {
                return Err(invalid());
            }
            for k in ["mempool_min_sat_per_kvb", "relay_min_sat_per_kvb"] {
                let n = number(&hint[k])?;
                if n > cap {
                    return Err(invalid());
                }
                rate = rate.max(n);
            }
        }
        Some("core_policy_hint" | "electrum_fee_policy") => {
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
            let electrum = hint["source"] == "electrum_fee_policy";
            if electrum != (obs["source"] == "electrum")
                || hint["mempool_acceptance"] != if electrum { "not_requested" } else { "allowed" }
                || ["txid", "wtxid", "vsize", "fee_sat"]
                    .iter()
                    .any(|k| hint[k] != r[k])
            {
                return Err(invalid());
            }
        }
        _ => return Err(invalid()),
    }
    if hint["estimate"].is_null() {
        if policy["require_estimate"] == true {
            return Err(invalid());
        }
    } else {
        let e = &hint["estimate"];
        fields(e, &["blocks", "sat_per_kvb"])?;
        let count = number(&e["blocks"])?;
        let n = number(&e["sat_per_kvb"])?;
        if count == 0 || count > blocks || n == 0 || n > cap {
            return Err(invalid());
        }
        rate = rate.max(n);
    }
    let required = (u128::from(rate) * u128::from(size)).div_ceil(1000);
    if number(&value["effective_sat_per_kvb"])? != rate
        || u128::from(number(&value["required_fee_sat"])?) != required
        || u128::from(fee) < required
        || number(&value["checked_at_utc"])? < number(&r["prepared_at_utc"])?
        || value["expires_at_utc"] != obs["expires_at_utc"]
        || number(&value["checked_at_utc"])? > number(&value["expires_at_utc"])?
    {
        return Err(invalid());
    }
    Ok(())
}
#[wasm_bindgen]
pub fn validate_browser_emergency_refund_history(
    snapshot_json: &str,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<String, JsValue> {
    validate_emergency_history(
        HistoryInput::Raw(snapshot_json),
        journal_revision,
        writer_epoch,
    )?
    .finish(invalid)
}
pub(super) fn validate_emergency_history<'a>(
    input: HistoryInput<'a>,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<HistorySummary<'a>, JsValue> {
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
    let revision = counter(&json!(journal_revision))?;
    let epoch = counter(&json!(writer_epoch))?;
    let source = source(snapshot, revision, epoch, true)?;
    let private = &snapshot["private_material"];
    for k in private.as_object().ok_or_else(invalid)?.keys() {
        if k.starts_with("emergency_refund")
            && ![
                "emergency_refunds",
                "emergency_refund_attempts",
                "emergency_refund_deliveries",
            ]
            .contains(&k.as_str())
        {
            return Err(invalid());
        }
    }
    if snapshot["runtime"]
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .any(|k| k.starts_with("emergency_refund"))
    {
        return Err(invalid());
    }
    let mut previous = None;
    let mut previous_fee = 0;
    if let Some(queued) = private.get("queued_refund") {
        let r = &queued["record"];
        record(&source, r)?;
        previous_fee = number(&r["fee_sat"])?;
        previous = Some(predecessor(
            r,
            "ordinary",
            &digest("Purity/BrowserRefundPredecessor/v1", r)?,
        ));
    }
    let mut candidates = BTreeMap::new();
    let mut prior = 0;
    for candidate in entries(&private["emergency_refunds"], 128)? {
        fields(candidate, &["body", "context", "raw_hex", "txid"])?;
        let body = &candidate["body"];
        fields(body, &["review", "record"])?;
        let review = &body["review"];
        let plan = &review["plan"];
        let r = &body["record"];
        let replacing = review["kind"] == "purity-browser-refund-replacement-v1";
        let mut keys = vec![
            "kind",
            "trade_id",
            "agreement_id",
            "local_author_pubkey",
            "leg",
            "journal_revision",
            "writer_epoch",
            "origin",
            "state_digest",
            "nonce",
            "chain",
            "plan",
            "node_hint",
            "reviewed_at_utc",
            "expires_at_utc",
        ];
        if replacing {
            keys.extend([
                "predecessor",
                "package_hint",
                "min_fee_increment_sat",
                "fee_policy",
            ]);
        }
        fields(review, &keys)?;
        let current = review_counters(review, &source, snapshot, revision, epoch)?;
        if !replacing && review["kind"] != "purity-browser-emergency-refund-v1"
            || current <= prior
            || review["local_author_pubkey"] != source.actor
            || review["leg"] != source.frozen["leg"]
            || review["chain"] != source.chain
        {
            return Err(invalid());
        }
        fields(
            plan,
            &[
                "format",
                "frozen_funding_txid",
                "frozen_funding_wtxid",
                "frozen_at_utc",
                "parameters_json",
                "funding_observation",
                "tip_mtp",
                "refund_locktime",
                "spend_request_json",
                "template",
                "prepared_at_utc",
                "expires_at_utc",
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
            ],
        )?;
        let p = parse(text(&plan["parameters_json"])?)?;
        fields(&p, &["fee_sat", "local_fee_cap", "local_min_net_amount"])?;
        for value in p.as_object().ok_or_else(invalid)?.values() {
            number(value)?;
        }
        let request = parse(text(&r["request_json"])?)?;
        let spend = json!({"leg":source.frozen["leg"],"branch":"refund","funding_txid":source.frozen["txid"],"funding_vout":"0","fee_sat":p["fee_sat"],"local_fee_cap":p["local_fee_cap"],"local_min_net_amount":p["local_min_net_amount"]});
        if plan["format"] != "purity-browser-refund-plan-v1"
            || plan["frozen_funding_txid"] != source.frozen["txid"]
            || plan["frozen_funding_wtxid"] != source.frozen["wtxid"]
            || plan["frozen_at_utc"] != source.frozen["frozen_at_utc"]
            || [
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
            ]
            .iter()
            .any(|k| plan[k] != false)
            || number(&p["fee_sat"])? == 0
            || number(&p["fee_sat"])? > number(&p["local_fee_cap"])?
            || parse(text(&plan["spend_request_json"])?)? != spend
            || parse(&build_swap_spend(
                source.context,
                text(&plan["spend_request_json"])?,
            )?)? != plan["template"]
            || request
                != json!({"fee_sat":p["fee_sat"],"local_fee_cap":p["local_fee_cap"],"local_min_net_amount":p["local_min_net_amount"],"signature_hex":request["signature_hex"]})
        {
            return Err(invalid());
        }
        record(&source, r)?;
        let fee = number(&r["fee_sat"])?;
        let prepared = number(&plan["prepared_at_utc"])?;
        let expiry = number(&plan["expires_at_utc"])?;
        let ceiling = prepared
            .checked_add(30)
            .ok_or_else(invalid)?
            .min(number(&plan["funding_observation"]["expires_at_utc"])?);
        if candidate["raw_hex"] != r["signed_tx_hex"]
            || candidate["txid"] != r["txid"]
            || r["unsigned_tx_hex"] != plan["template"]["unsigned_tx_hex"]
            || r["txid"] != plan["template"]["txid"]
            || r["tip_mtp"] != plan["tip_mtp"]
            || r["refund_locktime"] != plan["refund_locktime"]
            || r["frozen_funding_txid"] != plan["frozen_funding_txid"]
            || fee <= previous_fee
            || number(&r["prepared_at_utc"])? < prepared
            || number(&r["prepared_at_utc"])? > expiry
            || review["reviewed_at_utc"] != plan["prepared_at_utc"]
            || review["expires_at_utc"] != plan["expires_at_utc"]
            || expiry != ceiling
            || expiry < prepared
        {
            return Err(invalid());
        }
        let mut at_plan = r.clone();
        at_plan["funding_observation"] = plan["funding_observation"].clone();
        at_plan["prepared_at_utc"] = plan["prepared_at_utc"].clone();
        record(&source, &at_plan)?;
        if replacing {
            let old = previous.as_ref().ok_or_else(invalid)?;
            if review["predecessor"] != *old {
                return Err(invalid());
            }
            let (_, floor, _) = fee_policy(&review["fee_policy"])?;
            if u128::from(fee)
                < (u128::from(floor) * u128::from(number(&r["vsize"])?)).div_ceil(1000)
            {
                return Err(invalid());
            }
            if review["node_hint"]["source"] == "electrum_outpoint_hint" {
                if !review["package_hint"].is_null() {
                    return Err(invalid());
                }
                positive(
                    &review["node_hint"],
                    &plan["funding_observation"],
                    &plan["tip_mtp"],
                    &source,
                )?;
                unspent_replacement_fee(r, old, &review["min_fee_increment_sat"])?;
            } else {
                replacement(
                    &review["node_hint"],
                    &at_plan,
                    &source,
                    old,
                    &review["package_hint"],
                    &review["min_fee_increment_sat"],
                )?;
            }
        } else {
            positive(
                &review["node_hint"],
                &plan["funding_observation"],
                &plan["tip_mtp"],
                &source,
            )?;
        }
        let id = text(&candidate["context"])?;
        if digest(
            if replacing {
                "Purity/BrowserRefundReplacement/v1"
            } else {
                "Purity/BrowserEmergencyRefund/v1"
            },
            review,
        )? != id
            || candidates.insert(id.to_owned(), candidate).is_some()
        {
            return Err(invalid());
        }
        previous_fee = fee;
        prior = current;
        previous = Some(predecessor(r, "emergency", id));
    }
    let mut attempts = BTreeMap::new();
    prior = 0;
    if let Some(values) = private.get("emergency_refund_attempts") {
        for (index, attempt) in entries(values, 64)?.iter().enumerate() {
            fields(attempt, &["body", "context"])?;
            let body = &attempt["body"];
            let replacing = body["kind"] == "purity-browser-refund-replacement-dispatch-v1";
            let mut keys = vec![
                "kind",
                "trade_id",
                "agreement_id",
                "candidate_context",
                "txid",
                "journal_revision",
                "writer_epoch",
                "origin",
                "state_digest",
                "nonce",
                "max_fee_sat",
                "assessment",
                "node_hint",
                "reviewed_at_utc",
                "expires_at_utc",
            ];
            if replacing {
                keys.extend(["package_hint", "min_fee_increment_sat"]);
            }
            if body.get("admission").is_some() {
                keys.push("admission");
            }
            fields(body, &keys)?;
            let current = review_counters(body, &source, snapshot, revision, epoch)?;
            let candidate = candidates
                .get(text(&body["candidate_context"])?)
                .ok_or_else(invalid)?;
            let review = &candidate["body"]["review"];
            let a = &body["assessment"];
            let r = &a["record"];
            assessment(a, &source)?;
            let prepared = number(&body["reviewed_at_utc"])?;
            let expiry = number(&body["expires_at_utc"])?;
            if !replacing && body["kind"] != "purity-browser-emergency-refund-dispatch-v1"
                || replacing != (review["kind"] == "purity-browser-refund-replacement-v1")
                || current <= prior
                || current <= counter(&review["journal_revision"])?
                || body["txid"] != candidate["txid"]
                || r["signed_tx_hex"] != candidate["raw_hex"]
                || r["txid"] != candidate["txid"]
                || r["request_json"] != candidate["body"]["record"]["request_json"]
                || a["checked_at_utc"] != body["reviewed_at_utc"]
                || expiry
                    != prepared
                        .checked_add(30)
                        .ok_or_else(invalid)?
                        .min(number(&a["expires_at_utc"])?)
                || expiry < prepared
                || number(&body["max_fee_sat"])? == 0
                || number(&r["fee_sat"])? > number(&body["max_fee_sat"])?
            {
                return Err(invalid());
            }
            let admission = body
                .get("admission")
                .map(text)
                .transpose()?
                .unwrap_or(if replacing { "replacement" } else { "unspent" });
            if !matches!(admission, "replacement" | "unspent")
                || !replacing && admission != "unspent"
                || replacing && admission == "unspent" && !body["package_hint"].is_null()
                || replacing && body["min_fee_increment_sat"] != review["min_fee_increment_sat"]
            {
                return Err(invalid());
            }
            if admission == "replacement" {
                replacement(
                    &body["node_hint"],
                    r,
                    &source,
                    &review["predecessor"],
                    &body["package_hint"],
                    &body["min_fee_increment_sat"],
                )?;
            } else {
                positive(
                    &body["node_hint"],
                    &r["funding_observation"],
                    &r["tip_mtp"],
                    &source,
                )?;
                if replacing && body["node_hint"]["source"] == "electrum_outpoint_hint" {
                    unspent_replacement_fee(
                        r,
                        &review["predecessor"],
                        &body["min_fee_increment_sat"],
                    )?;
                }
            }
            let id = text(&attempt["context"])?;
            if digest(
                if replacing {
                    "Purity/BrowserRefundReplacementDispatch/v1"
                } else {
                    "Purity/BrowserEmergencyRefundDispatch/v1"
                },
                body,
            )? != id
                || attempts.insert(id.to_owned(), (index, body)).is_some()
            {
                return Err(invalid());
            }
            prior = current;
        }
    }
    let mut delivered = BTreeSet::new();
    let mut previous_index = None;
    if let Some(values) = private.get("emergency_refund_deliveries") {
        let values = entries(values, 64)?;
        if values.len() > attempts.len() {
            return Err(invalid());
        }
        for d in values {
            fields(d, &["attempt_context", "observed_at_utc", "result"])?;
            let id = text(&d["attempt_context"])?;
            let (index, attempt) = attempts.get(id).ok_or_else(invalid)?;
            let r = &d["result"];
            let state = text(&r["state"])?;
            fields(
                r,
                if state == "rejected" {
                    &["state", "txid", "code"]
                } else {
                    &["state", "txid"]
                },
            )?;
            if !matches!(state, "accepted" | "rejected" | "unknown")
                || r["txid"] != attempt["txid"]
                || number(&d["observed_at_utc"])? < number(&attempt["reviewed_at_utc"])?
                || previous_index.is_some_and(|n| *index <= n)
                || !delivered.insert(id.to_owned())
                || state == "rejected"
                    && r["code"]
                        .as_i64()
                        .is_none_or(|n| n.unsigned_abs() > 9_007_199_254_740_991)
            {
                return Err(invalid());
            }
            previous_index = Some(*index);
        }
    }
    let summary = json!({"format":"purity-browser-native-refund-history-v1","role":snapshot["state"]["role"],"trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":source.actor,"journal_revision":journal_revision,"writer_epoch":writer_epoch,"candidate_count":candidates.len().to_string(),"attempt_count":attempts.len().to_string(),"delivery_count":delivered.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserEmergencyRefundHistory/v1",
        "history_digest",
        json!({"journal_revision":journal_revision,"writer_epoch":writer_epoch}),
    ))
}

#[wasm_bindgen]
pub fn validate_browser_ordinary_refund_history(
    snapshot_json: &str,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<String, JsValue> {
    validate_ordinary_history(
        HistoryInput::Raw(snapshot_json),
        journal_revision,
        writer_epoch,
    )?
    .finish(invalid)
}
pub(super) fn validate_ordinary_history<'a>(
    input: HistoryInput<'a>,
    journal_revision: &str,
    writer_epoch: &str,
) -> Result<HistorySummary<'a>, JsValue> {
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
    let revision = counter(&json!(journal_revision))?;
    let epoch = counter(&json!(writer_epoch))?;
    let source = source(snapshot, revision, epoch, false)?;
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    let keys: Vec<_> = private.as_object().ok_or_else(invalid)?.keys().collect();
    for k in &keys {
        if k.starts_with("queued_refund") && *k != "queued_refund"
            || k.starts_with("refund_") && !k.starts_with("refund_attempt_")
        {
            return Err(invalid());
        }
    }
    if runtime.as_object().ok_or_else(invalid)?.keys().any(|k| {
        k.starts_with("queued_refund") || k.starts_with("refund_") && k != "refund_deliveries"
    }) {
        return Err(invalid());
    }
    let queue = &private["queued_refund"];
    fields(
        queue,
        &["format", "writer_epoch", "queued_at_utc", "record"],
    )?;
    let r = &queue["record"];
    record(&source, r)?;
    let queued_at = number(&queue["queued_at_utc"])?;
    let queue_epoch = counter(&queue["writer_epoch"])?;
    if queue["format"] != "purity-browser-refund-queue-v1"
        || queue_epoch > epoch
        || queued_at < number(&r["prepared_at_utc"])?
        || queued_at > number(&r["funding_observation"]["expires_at_utc"])?
    {
        return Err(invalid());
    }
    let id = format!("refund:{}", text(&r["txid"])?);
    let actions: Vec<_> = snapshot["outbox"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|a| {
            a["kind"] == "BROADCAST_REFUND"
                && (private.get("managed_refunds").is_none() || a["action_id"] == id)
        })
        .collect();
    let expected = json!({"action_id":id,"kind":"BROADCAST_REFUND","payload":{"type":"BROADCAST_REFUND","txid":r["txid"],"raw_hex":r["signed_tx_hex"]},"acknowledged":false});
    if actions.len() != 1 || *actions[0] != expected {
        return Err(invalid());
    }
    let confirmations = keys
        .iter()
        .filter(|k| k.starts_with("funding_confirmation_"))
        .count();
    if confirmations == 0 || confirmations > 256 {
        return Err(invalid());
    }
    let mut blocks = BTreeMap::new();
    for i in 1..=confirmations {
        let confirmation = &private[format!("funding_confirmation_{i}")];
        fields(confirmation, &["format", "observation"])?;
        let obs = &confirmation["observation"];
        confirmed_observation(&source, obs, true)?;
        let funding = &obs["funding"];
        if confirmation["format"] != "purity-browser-funding-confirmation-v1"
            || blocks
                .insert(
                    text(&funding["creation_block_hash"])?,
                    funding["confirmed_wtxid"].as_str(),
                )
                .is_some()
        {
            return Err(invalid());
        }
    }
    let matches_confirmation = |record: &Value| -> Result<bool, JsValue> {
        let funding = &record["funding_observation"]["funding"];
        Ok(blocks
            .get(text(&funding["creation_block_hash"])?)
            .is_some_and(|witness| {
                witness.is_none_or(|wtxid| {
                    funding["confirmed_wtxid"]
                        .as_str()
                        .is_none_or(|observed| observed == wtxid)
                })
            }))
    };
    if !matches_confirmation(r)? {
        return Err(invalid());
    }
    let count = keys
        .iter()
        .filter(|k| k.starts_with("refund_attempt_"))
        .count();
    if count > 64 {
        return Err(invalid());
    }
    let mut prior_epoch = queue_epoch;
    let mut prior_time = queued_at;
    for i in 1..=count {
        let attempt = &private[format!("refund_attempt_{i}")];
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
        let a = &attempt["assessment"];
        assessment(a, &source)?;
        let fresh = &a["record"];
        let current_epoch = counter(&attempt["writer_epoch"])?;
        let attempted = number(&attempt["attempted_at_utc"])?;
        if attempt["format"] != "purity-browser-refund-attempt-v1"
            || number(&attempt["index"])? != i as u64
            || attempt["action_id"] != id
            || current_epoch < prior_epoch
            || current_epoch > epoch
            || attempted < prior_time
            || attempted < number(&a["checked_at_utc"])?
            || attempted > number(&a["expires_at_utc"])?
            || fresh["request_json"] != r["request_json"]
            || fresh["signed_tx_hex"] != r["signed_tx_hex"]
            || number(&fresh["prepared_at_utc"])? < queued_at
            || !matches_confirmation(fresh)?
        {
            return Err(invalid());
        }
        prior_epoch = current_epoch;
        prior_time = attempted;
    }
    let empty = json!([]);
    let deliveries = runtime
        .get("refund_deliveries")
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
        let attempt = &private[format!("refund_attempt_{i}")];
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
            || result["txid"] != r["txid"]
            || observed < number(&attempt["attempted_at_utc"])?
            || observed < prior_time
            || state == "rejected"
                && result["code"]
                    .as_i64()
                    .is_none_or(|n| n.unsigned_abs() > 9_007_199_254_740_991)
        {
            return Err(invalid());
        }
        prior_time = observed;
    }
    let summary = json!({"format":"purity-browser-native-ordinary-refund-history-v1","role":snapshot["state"]["role"],"trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":source.actor,"journal_revision":journal_revision,"writer_epoch":writer_epoch,"candidate_count":"1","attempt_count":count.to_string(),"delivery_count":deliveries.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserOrdinaryRefundHistory/v1",
        "history_digest",
        json!({"journal_revision":journal_revision,"writer_epoch":writer_epoch}),
    ))
}
