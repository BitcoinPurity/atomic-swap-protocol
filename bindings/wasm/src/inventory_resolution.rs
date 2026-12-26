use crate::{
    recovery_authorization::{counter, fields, hash, number},
    recovery_keys::commitment,
    transactions::{decode, Context},
};
use purity_order_protocol::Resolution;
use purity_swap::RecoveryKeyProof;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser maker inventory resolution")
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    purity_wire::parse_local_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn digest(tag: &str, value: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, value).map_err(|_| invalid())
}
fn binding(value: &Value) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "order_revision",
            "swap_revision",
            "writer_epoch",
            "state_digest",
            "source_digest",
            "nonce",
        ],
    )?;
    for key in ["order_revision", "swap_revision", "writer_epoch"] {
        counter(&value[key])?;
    }
    for key in ["state_digest", "source_digest", "nonce"] {
        hash(&value[key])?;
    }
    Ok(())
}
pub(super) fn accepted(context: &str, ledger: &Value) -> Result<Value, JsValue> {
    let signed: Context = decode(context)?;
    let agreement = signed.agreement()?;
    let raw: Value = decode(context)?;
    let actor = ledger["maker_pubkey"].as_str().ok_or_else(invalid)?;
    if raw["order"] != parse(ledger["order_json"].as_str().ok_or_else(invalid)?)?
        || raw["asset_limits"] != parse(ledger["asset_limits_json"].as_str().ok_or_else(invalid)?)?
        || ledger["order_id"] != raw["order"]["event_id"]
        || raw["order"]["author_pubkey"] != actor
    {
        return Err(invalid());
    }
    let entries = ledger["entries"].as_array().ok_or_else(invalid)?;
    let mut found = false;
    for entry in entries {
        if entry["kind"] == "Accept" {
            let accept = parse(entry["accept_json"].as_str().ok_or_else(invalid)?)?;
            if accept["event_id"] == agreement.accept_event_id() {
                if found
                    || accept != raw["accept"]
                    || parse(entry["take_json"].as_str().ok_or_else(invalid)?)? != raw["take"]
                {
                    return Err(invalid());
                }
                found = true;
            }
        } else if entry["kind"] == "Resolution" {
            let old = parse(entry["record_json"].as_str().ok_or_else(invalid)?)?;
            if old["body"]["trade_id"] == agreement.validated().trade_id() {
                return Err(invalid());
            }
        }
    }
    if !found {
        return Err(invalid());
    }
    commitment(context, actor)
}

fn public_only(value: &Value) -> Result<(), JsValue> {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if [
                    "secret_hex",
                    "raw_hex",
                    "signed_tx_hex",
                    "private_key",
                    "preimage",
                ]
                .contains(&key.as_str())
                {
                    return Err(invalid());
                }
                public_only(child)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                public_only(item)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn review_bound(context: &str, review: &Value, known: &Value) -> Result<Resolution, JsValue> {
    fields(
        review,
        &[
            "format",
            "context_id",
            "trade_id",
            "agreement_id",
            "accept_event_id",
            "local_author_pubkey",
            "outcome",
            "first",
            "second",
            "policy",
            "first_recent_reorg_depth",
            "second_recent_reorg_depth",
            "decision",
            "reorg_history",
            "expires_at_utc",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
            "recorded_history_digest",
            "first_verified_reorg_floor",
            "second_verified_reorg_floor",
            "first_unanchored_spend_count",
            "second_unanchored_spend_count",
            "history_scope",
            "utc_lower",
            "utc_upper",
            "checked_at_utc",
        ],
    )?;
    public_only(review)?;
    let signed: Context = decode(context)?;
    let agreement = signed.agreement()?;
    if review["format"] != "purity-browser-settlement-review-v1"
        || review["context_id"]
            != digest(
                "Purity/BrowserSettlementContext/v1",
                &serde_json::to_value(&signed).map_err(|_| invalid())?,
            )?
        || review["trade_id"] != known["trade_id"]
        || review["agreement_id"] != known["agreement_id"]
        || review["accept_event_id"] != agreement.accept_event_id()
        || review["local_author_pubkey"] != known["keys"]["identity_pubkey"]
        || review["decision"] != "passes_declared_fixed_path_settlement_assumptions"
        || review["history_scope"] != "supplied_records_only"
        || review["reorg_history"] != "verified_supplied_recorded_paths"
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ]
        .iter()
        .any(|k| review[k] != false)
    {
        return Err(invalid());
    }
    hash(&review["recorded_history_digest"])?;
    let lower = number(&review["utc_lower"])?;
    let upper = number(&review["utc_upper"])?;
    if lower > upper
        || upper != number(&review["checked_at_utc"])?
        || upper > number(&review["expires_at_utc"])?
    {
        return Err(invalid());
    }
    for key in [
        "first_recent_reorg_depth",
        "second_recent_reorg_depth",
        "first_verified_reorg_floor",
        "second_verified_reorg_floor",
        "first_unanchored_spend_count",
        "second_unanchored_spend_count",
    ] {
        u32::try_from(number(&review[key])?).map_err(|_| invalid())?;
    }
    fields(
        &review["policy"],
        &[
            "first",
            "second",
            "max_clock_uncertainty",
            "max_first_amount",
            "max_second_amount",
        ],
    )?;
    for key in [
        "max_clock_uncertainty",
        "max_first_amount",
        "max_second_amount",
    ] {
        number(&review["policy"][key])?;
    }
    for name in ["first", "second"] {
        fields(
            &review["policy"][name],
            &[
                "min_confirmations",
                "min_chainwork_delta",
                "max_recent_reorg_depth",
                "max_age",
            ],
        )?;
        for key in [
            "min_confirmations",
            "min_chainwork_delta",
            "max_recent_reorg_depth",
            "max_age",
        ] {
            number(&review["policy"][name][key])?;
        }
        let leg = &review[name];
        fields(
            leg,
            &[
                "accept_event_id",
                "agreement_id",
                "binding_type",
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
                "notice_event_id",
                "observed_at_utc",
                "outpoint_txid",
                "outpoint_vout",
                "profile",
                "recovery_reactivated",
                "secret_exposure_authorized",
                "source",
                "spend",
                "start_height",
                "status",
                "tip_chainwork",
                "tip_hash",
                "tip_height",
                "trade_id",
                "utxo_status",
            ],
        )?;
        fields(
            &leg["funding"],
            &[
                "amount_sat",
                "chain_status",
                "confirmations",
                "creation_block_hash",
                "creation_height",
                "is_coinbase",
                "script_pubkey",
                "txid",
                "vout",
                "wtxid",
            ],
        )?;
        fields(
            &leg["spend"],
            &[
                "agreed_payment",
                "block_hash",
                "branch",
                "chainwork_delta",
                "confirmations",
                "height",
                "parent_mtp",
                "secret_publicly_observed",
                "txid",
                "wtxid",
            ],
        )?;
        if leg["leg"] != name
            || leg["trade_id"] != known["trade_id"]
            || leg["agreement_id"] != known["agreement_id"]
            || leg["accept_event_id"] != agreement.accept_event_id()
            || leg["local_author_pubkey"] != review["local_author_pubkey"]
            || leg["status"] != "confirmed_spent"
            || leg["spend"]["agreed_payment"] != true
            || leg["spend"]["branch"]
                != if review["outcome"] == "redeemed" {
                    "redeem"
                } else {
                    "refund"
                }
            || number(&leg["observed_at_utc"])? > number(&leg["checked_at_utc"])?
            || number(&leg["checked_at_utc"])? > upper
            || number(&leg["expires_at_utc"])? < upper
            || [
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
                "recovery_reactivated",
            ]
            .iter()
            .any(|k| leg[k] != false)
        {
            return Err(invalid());
        }
    }
    match review["outcome"].as_str() {
        Some("redeemed") => Ok(Resolution::Settled),
        Some("refunded") => Ok(Resolution::RefundConfirmed),
        _ => Err(invalid()),
    }
}

pub(super) fn request(
    context: &str,
    review: &Value,
    ledger_raw: &str,
    binding_raw: &str,
    now: u64,
) -> Result<String, JsValue> {
    let validated =
        crate::order_ledger::validate_browser_order_ledger(ledger_raw, &now.to_string())?;
    let ledger = parse(&validated)?;
    let known = accepted(context, &ledger)?;
    let resolution = resolution_bound(context, review, &known)?;
    let bound = parse(binding_raw)?;
    binding(&bound)?;
    unreleased_binding(review, &bound)?;
    let signed: Value = decode(context)?;
    let expires = now
        .checked_add(30)
        .ok_or_else(invalid)?
        .min(number(&review["expires_at_utc"])?);
    let body = json!({"kind":"browser-maker-inventory-resolution-v1", "context_json":context,
        "order_id":ledger["order_id"],"trade_id":known["trade_id"],"take_id":signed["take"]["event_id"],
        "accept_event_id":signed["accept"]["event_id"],"agreement_id":known["agreement_id"],
        "ledger_digest":digest("Purity/BrowserMakerLedgerState/v1", &ledger)?,"binding":bound,
        "resolution":resolution,"keys":known["keys"],"review":review,"issued_at_utc":now.to_string(),"expires_at_utc":expires.to_string()});
    let challenge = digest("Purity/BrowserInventoryResolution/v1", &body)?;
    let record = json!({"format":"purity-browser-inventory-resolution-v1","context":challenge,"body":body,"key_proof":null});
    Ok(json!({"body":body,"context":challenge,"record":record,"inventory_release_authorized":false,
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "recovery_reactivated":false,"receipt_authorized":false}).to_string())
}

pub(super) fn validate_record(
    ledger: &Value,
    raw: &str,
    at: u64,
) -> Result<(String, Resolution), JsValue> {
    let record = parse(raw)?;
    if record["format"] == "purity-signet-inventory-resolution-v1" {
        return crate::signet_inventory::validate_record(ledger, raw, at).ok_or_else(invalid);
    }
    fields(&record, &["format", "context", "body", "key_proof"])?;
    let body = &record["body"];
    fields(
        body,
        &[
            "kind",
            "context_json",
            "order_id",
            "trade_id",
            "take_id",
            "accept_event_id",
            "agreement_id",
            "ledger_digest",
            "binding",
            "resolution",
            "keys",
            "review",
            "issued_at_utc",
            "expires_at_utc",
        ],
    )?;
    binding(&body["binding"])?;
    unreleased_binding(&body["review"], &body["binding"])?;
    let context = body["context_json"].as_str().ok_or_else(invalid)?;
    let known = accepted(context, ledger)?;
    let signed: Value = decode(context)?;
    let resolution = resolution_bound(context, &body["review"], &known)?;
    let issued = number(&body["issued_at_utc"])?;
    let expires = number(&body["expires_at_utc"])?;
    if record["format"] != "purity-browser-inventory-resolution-v1"
        || body["kind"] != "browser-maker-inventory-resolution-v1"
        || body["order_id"] != ledger["order_id"]
        || body["trade_id"] != known["trade_id"]
        || body["agreement_id"] != known["agreement_id"]
        || body["take_id"] != signed["take"]["event_id"]
        || body["accept_event_id"] != signed["accept"]["event_id"]
        || body["keys"] != known["keys"]
        || body["resolution"] != serde_json::to_value(resolution).map_err(|_| invalid())?
        || body["ledger_digest"] != digest("Purity/BrowserMakerLedgerState/v1", ledger)?
        || at < issued
        || at > expires
        || expires < issued
        || expires > issued.checked_add(30).ok_or_else(invalid)?
        || issued != number(&body["review"]["checked_at_utc"])?
        || expires > number(&body["review"]["expires_at_utc"])?
        || record["context"] != digest("Purity/BrowserInventoryResolution/v1", body)?
    {
        return Err(invalid());
    }
    let proof: RecoveryKeyProof =
        serde_json::from_value(record["key_proof"].clone()).map_err(|_| invalid())?;
    proof
        .verify(
            record["context"].as_str().ok_or_else(invalid)?,
            &known["keys"],
        )
        .map_err(|_| invalid())?;
    Ok((
        known["trade_id"].as_str().ok_or_else(invalid)?.into(),
        resolution,
    ))
}

pub(super) fn prepare(
    context: &str,
    current: &Value,
    ledger: &str,
    raw: &str,
    now: u64,
) -> Result<String, JsValue> {
    let record = parse(raw)?;
    let body = &record["body"];
    let issued = number(&body["issued_at_utc"])?;
    if body["context_json"] != context || now < issued || now > number(&body["expires_at_utc"])? {
        return Err(invalid());
    }
    let mut previous = body["review"].clone();
    let mut current = current.clone();
    // UTC advances during approval; every chain, risk and history commitment remains exact.
    for key in ["utc_lower", "utc_upper", "checked_at_utc"] {
        previous.as_object_mut().ok_or_else(invalid)?.remove(key);
        current.as_object_mut().ok_or_else(invalid)?.remove(key);
    }
    if current["format"] == "purity-browser-cancellation-review-v1" {
        if number(&current["observed_at_utc"])? < number(&previous["observed_at_utc"])? {
            return Err(invalid());
        }
        previous
            .as_object_mut()
            .ok_or_else(invalid)?
            .remove("observed_at_utc");
        current
            .as_object_mut()
            .ok_or_else(invalid)?
            .remove("observed_at_utc");
    }
    for name in if current["format"] == "purity-browser-cancellation-review-v1" {
        &[][..]
    } else {
        &["first", "second"][..]
    } {
        for key in ["observed_at_utc", "checked_at_utc", "expires_at_utc"] {
            if number(&current[name][key])? < number(&previous[name][key])? {
                return Err(invalid());
            }
            previous[name]
                .as_object_mut()
                .ok_or_else(invalid)?
                .remove(key);
            current[name]
                .as_object_mut()
                .ok_or_else(invalid)?
                .remove(key);
        }
    }
    if number(&current["expires_at_utc"])? < number(&previous["expires_at_utc"])? {
        return Err(invalid());
    }
    previous
        .as_object_mut()
        .ok_or_else(invalid)?
        .remove("expires_at_utc");
    current
        .as_object_mut()
        .ok_or_else(invalid)?
        .remove("expires_at_utc");
    if previous != current {
        return Err(invalid());
    }
    crate::order_ledger::prepare_resolution(ledger, raw, now)
}

fn unreleased_binding(review: &Value, bound: &Value) -> Result<(), JsValue> {
    if !matches!(
        review["format"].as_str(),
        Some(
            "purity-browser-unreleased-inventory-review-v1"
                | "purity-browser-post-ready-unreleased-inventory-review-v1"
        )
    ) {
        return Ok(());
    }
    if review["state_digest"] != bound["state_digest"]
        || review["source_digest"] != bound["source_digest"]
        || number(&review["abort_source_revision"])? >= number(&bound["swap_revision"])?
        || number(&review["abort_source_epoch"])? > number(&bound["writer_epoch"])?
    {
        return Err(invalid());
    }
    Ok(())
}

fn cancellation_bound(context: &str, review: &Value, known: &Value) -> Result<Resolution, JsValue> {
    fields(
        review,
        &[
            "format",
            "context_id",
            "source_digest",
            "trade_id",
            "agreement_id",
            "accept_event_id",
            "local_author_pubkey",
            "leg",
            "profile",
            "original_txid",
            "cancel_txid",
            "cancel_wtxid",
            "cancel_block",
            "cancel_height",
            "tip_hash",
            "tip_height",
            "tip_chainwork",
            "conflicting_inputs",
            "confirmations",
            "chainwork_delta",
            "policy",
            "checked_at_utc",
            "expires_at_utc",
            "utc_lower",
            "utc_upper",
            "observed_at_utc",
            "decision",
            "reorg_history",
            "recorded_history_digest",
            "verified_reorg_floor",
            "unanchored_spend_count",
            "history_scope",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ],
    )?;
    public_only(review)?;
    let signed: Context = decode(context)?;
    let raw: Value = decode(context)?;
    let own = if known["role"] == "Initiator" {
        "first"
    } else {
        "second"
    };
    if raw["order"]["author_pubkey"] != known["keys"]["identity_pubkey"]
        || review["context_id"]
            != digest(
                "Purity/BrowserCancellationContext/v1",
                &serde_json::to_value(&signed).map_err(|_| invalid())?,
            )?
        || review["trade_id"] != known["trade_id"]
        || review["agreement_id"] != known["agreement_id"]
        || review["accept_event_id"] != signed.agreement()?.accept_event_id()
        || review["local_author_pubkey"] != known["keys"]["identity_pubkey"]
        || review["leg"] != own
        || review["profile"] != raw["accept"]["payload"]["settlement"][own]["chain_profile"]
        || review["decision"] != "passes_declared_cancellation_assumptions"
        || review["history_scope"] != "supplied_records_only"
        || review["reorg_history"] != "verified_supplied_recorded_paths"
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ]
        .iter()
        .any(|k| review[k] != false)
    {
        return Err(invalid());
    }
    for name in [
        "source_digest",
        "original_txid",
        "cancel_txid",
        "cancel_wtxid",
        "cancel_block",
        "tip_hash",
        "tip_chainwork",
        "chainwork_delta",
        "recorded_history_digest",
    ] {
        hash(&review[name])?;
    }
    let declared = &review["policy"];
    fields(
        declared,
        &[
            "chain",
            "max_clock_uncertainty",
            "clock_uncertainty_seconds",
            "recent_reorg_depth",
        ],
    )?;
    let chain = &declared["chain"];
    fields(
        chain,
        &[
            "min_confirmations",
            "min_chainwork_delta",
            "max_recent_reorg_depth",
            "max_age",
        ],
    )?;
    let checked = number(&review["checked_at_utc"])?;
    let uncertainty = number(&declared["clock_uncertainty_seconds"])?;
    let lower = number(&review["utc_lower"])?;
    let upper = number(&review["utc_upper"])?;
    let expires = number(&review["expires_at_utc"])?;
    let depth: u32 = number(&declared["recent_reorg_depth"])?
        .try_into()
        .map_err(|_| invalid())?;
    let floor: u32 = number(&review["verified_reorg_floor"])?
        .try_into()
        .map_err(|_| invalid())?;
    let missing: u32 = number(&review["unanchored_spend_count"])?
        .try_into()
        .map_err(|_| invalid())?;
    let height = number(&review["cancel_height"])?;
    let tip_height = number(&review["tip_height"])?;
    let max_age = number(&chain["max_age"])?;
    if !(1..=30).contains(&max_age)
        || checked.checked_sub(uncertainty) != Some(lower)
        || checked.checked_add(uncertainty) != Some(upper)
        || checked > expires
        || expires > checked.checked_add(max_age).ok_or_else(invalid)?
        || expires
            > number(&review["observed_at_utc"])?
                .checked_add(max_age)
                .ok_or_else(invalid)?
        || height == 0
        || height > tip_height
        || tip_height
            .checked_sub(height)
            .and_then(|n| n.checked_add(1))
            != Some(number(&review["confirmations"])?)
        || floor > depth
        || missing > 0 && floor == 0
    {
        return Err(invalid());
    }
    let bytes32 = |v: &Value| -> Result<[u8; 32], JsValue> {
        crate::chain::bytes(v.as_str().ok_or_else(invalid)?, 32)?
            .try_into()
            .map_err(|_| invalid())
    };
    let points = review["conflicting_inputs"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .map(|v| {
            fields(v, &["txid", "vout"])?;
            hash(&v["txid"])?;
            Ok(bitcoin::OutPoint {
                txid: v["txid"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .parse()
                    .map_err(|_| invalid())?,
                vout: number(&v["vout"])?.try_into().map_err(|_| invalid())?,
            })
        })
        .collect::<Result<Vec<_>, JsValue>>()?;
    let policy = purity_swap::CancellationPolicy {
        chain: purity_swap::SettlementChainRisk {
            min_confirmations: number(&chain["min_confirmations"])?
                .try_into()
                .map_err(|_| invalid())?,
            min_chainwork_delta: number(&chain["min_chainwork_delta"])?.into(),
            max_recent_reorg_depth: number(&chain["max_recent_reorg_depth"])?
                .try_into()
                .map_err(|_| invalid())?,
            max_age,
        },
        max_clock_uncertainty: number(&declared["max_clock_uncertainty"])?,
    };
    let evidence = purity_swap::CancellationEvidence {
        profile: bytes32(&review["profile"])?,
        tip: bytes32(&review["tip_hash"])?,
        original_txid: bytes32(&review["original_txid"])?,
        cancel_txid: bytes32(&review["cancel_txid"])?,
        cancel_block: bytes32(&review["cancel_block"])?,
        conflicting_inputs: points,
        confirmations: number(&review["confirmations"])?
            .try_into()
            .map_err(|_| invalid())?,
        chainwork_delta: bytes32(&review["chainwork_delta"])?,
        recent_reorg_depth: depth,
        observed_utc: number(&review["observed_at_utc"])?,
    };
    purity_swap::evaluate_cancellation(&policy, &evidence, lower, upper).map_err(|_| invalid())?;
    Ok(Resolution::CancelConfirmed)
}

fn resolution_bound(context: &str, review: &Value, known: &Value) -> Result<Resolution, JsValue> {
    if review["format"] == "purity-browser-cancellation-review-v1" {
        return cancellation_bound(context, review, known);
    }
    if !matches!(
        review["format"].as_str(),
        Some(
            "purity-browser-unreleased-inventory-review-v1"
                | "purity-browser-post-ready-unreleased-inventory-review-v1"
        )
    ) {
        return review_bound(context, review, known);
    }
    let post = review["format"] == "purity-browser-post-ready-unreleased-inventory-review-v1";
    let mut names = vec![
        "format",
        "trade_id",
        "agreement_id",
        "accept_event_id",
        "local_author_pubkey",
        "local_role",
        "abort_event_id",
        "abort_json",
        "abort_source_revision",
        "abort_source_epoch",
        "state_digest",
        "source_digest",
        "origin",
        "checked_at_utc",
        "expires_at_utc",
    ];
    if post {
        names.push("ready_json");
    }
    fields(review, &names)?;
    public_only(review)?;
    let abort_json = review["abort_json"].as_str().ok_or_else(invalid)?;
    let abort = parse(abort_json)?;
    let actor = known["keys"]["identity_pubkey"]
        .as_str()
        .ok_or_else(invalid)?;
    let at = number(&abort["created_at"])?.to_string();
    let validated = parse(&if post {
        crate::private_intake::validate_browser_local_abort(
            context,
            actor,
            review["ready_json"].as_str().ok_or_else(invalid)?,
            abort_json,
            &at,
        )?
    } else {
        crate::private_intake::validate_browser_pre_ready_abort(context, actor, abort_json, &at)?
    })?;
    let signed: Value = decode(context)?;
    let origin = &review["origin"];
    fields(
        origin,
        &["format", "source_revision", "source_epoch", "state_digest"],
    )?;
    if number(&origin["source_revision"])? > 1_048_575
        || number(&review["abort_source_revision"])? > 1_048_575
    {
        return Err(invalid());
    }
    counter(&origin["source_epoch"])?;
    counter(&review["abort_source_epoch"])?;
    hash(&origin["state_digest"])?;
    hash(&review["state_digest"])?;
    hash(&review["source_digest"])?;
    let checked = number(&review["checked_at_utc"])?;
    if signed["order"]["author_pubkey"] != actor
        || review["trade_id"] != known["trade_id"]
        || review["agreement_id"] != known["agreement_id"]
        || review["accept_event_id"] != signed["accept"]["event_id"]
        || review["local_author_pubkey"] != actor
        || review["local_role"] != known["role"]
        || review["abort_event_id"] != validated["inner_event_id"]
        || origin["format"] != "purity-browser-recovery-origin-v1"
        || number(&origin["source_revision"])? > number(&review["abort_source_revision"])?
        || number(&origin["source_epoch"])? > number(&review["abort_source_epoch"])?
        || checked < number(&abort["created_at"])?
        || number(&review["expires_at_utc"])? != checked.checked_add(30).ok_or_else(invalid)?
    {
        return Err(invalid());
    }
    Ok(Resolution::UnreleasedAborted)
}

fn validate_post_ready_unreleased(
    snapshot: &Value,
    context: &str,
    actor: &str,
    now: u64,
) -> Result<(), JsValue> {
    let signed: Context = decode(context)?;
    let agreement = signed.agreement()?;
    let ready = snapshot["runtime"]["local_ready_json"]
        .as_str()
        .ok_or_else(invalid)?;
    let event = parse(ready)?;
    let mut control = crate::state::BrowserSwapState::new(context, actor)?;
    control.record_local_ready(ready, true, &number(&event["created_at"])?.to_string())?;
    if snapshot["state"]["peer_ready"] == true {
        let peer = snapshot["runtime"]["peer_ready_json"]
            .as_str()
            .ok_or_else(invalid)?;
        let created = number(&parse(peer)?["created_at"])?;
        if created > now
            || created
                > number(
                    &snapshot["private_material"]["terminal_controls"]["ABORT"]["prepared_at_utc"],
                )?
        {
            return Err(invalid());
        }
        control.record_peer_ready(peer, &created.to_string())?;
    } else if snapshot["runtime"].get("peer_ready_json").is_some() {
        return Err(invalid());
    }
    let scripts = [
        json!(hex::encode(
            agreement
                .validated()
                .first()
                .htlc
                .script_pubkey()
                .as_bytes()
        )),
        json!(hex::encode(
            agreement
                .validated()
                .second()
                .htlc
                .script_pubkey()
                .as_bytes()
        )),
    ];
    let watch = &snapshot["runtime"]["watch"];
    crate::watch_authorization::watch(watch, actor, agreement.validated().terms(), &scripts)?;
    if number(&watch["checked_at_utc"])? > now {
        return Err(invalid());
    }
    let own = if snapshot["state"]["role"] == "Initiator" {
        "first"
    } else {
        "second"
    };
    let abort_json = snapshot["private_material"]["terminal_controls"]["ABORT"]["inner_event_json"]
        .as_str()
        .ok_or_else(invalid)?;
    if parse(abort_json)?["payload"]["known_transactions"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .any(|v| v["leg"] == own)
    {
        return Err(invalid());
    }
    for name in ["first", "second"] {
        let leg = &watch["legs"][name];
        let birthday = event["payload"]["observation_start"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .find(|v| v["chain_profile"] == leg["chain_profile"])
            .ok_or_else(invalid)?;
        if leg["birthday_height"] != birthday["height"]
            || leg["birthday_block_hash"] != birthday["block_hash"]
            || leg["reorg_seen"] != false
            || !leg["error"].is_null()
            || (name == own
                && (leg["known_outputs"] != json!([])
                    || leg["known_spends"] != json!([])
                    || (!leg["last"].is_null() && leg["last"]["matches"] != json!([]))))
        {
            return Err(invalid());
        }
    }
    let causes = snapshot["runtime"]["watch_pause_causes"]
        .as_array()
        .ok_or_else(invalid)?;
    if causes.is_empty() || causes.len() > 3 {
        return Err(invalid());
    }
    let mut local = false;
    let mut peer = false;
    let mut isolated = false;
    for cause in causes {
        fields(
            cause,
            &["reason", "leg", "round", "observed_at_utc", "tip_hash"],
        )?;
        if !cause["leg"].is_null()
            || !cause["tip_hash"].is_null()
            || number(&cause["round"])? > number(&watch["round"])?
            || number(&cause["observed_at_utc"])? > now
        {
            return Err(invalid());
        }
        match cause["reason"].as_str() {
            Some("LOCAL_ABORT") if !local => local = true,
            Some("PEER_ABORT") if !peer => peer = true,
            Some("RECOVERY_ISOLATION") if !isolated => isolated = true,
            _ => return Err(invalid()),
        }
    }
    if !local {
        return Err(invalid());
    }
    let ready_actions: Vec<_> = snapshot["outbox"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|a| a["kind"] == "READY")
        .collect();
    if ready_actions.len() != 1
        || ready_actions[0]["action_id"]
            != format!("{}:READY", event["event_id"].as_str().ok_or_else(invalid)?)
        || ready_actions[0]["payload"] != json!({"inner_event_json":ready})
    {
        return Err(invalid());
    }
    Ok(())
}

fn unreleased_review(snapshot: &Value, now: u64) -> Result<(String, Value), JsValue> {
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
    let private = snapshot["private_material"]
        .as_object()
        .ok_or_else(invalid)?;
    let context = private
        .get("signed_context_json")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let actor = private
        .get("local_author_pubkey")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let known = commitment(context, actor)?;
    let signed: Value = decode(context)?;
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
    let post = state["ready_sent"] == true;
    let runtime = snapshot["runtime"].as_object().ok_or_else(invalid)?;
    if signed["order"]["author_pubkey"] != actor
        || snapshot["trade_id"] != known["trade_id"]
        || snapshot["agreement_id"] != known["agreement_id"]
        || state["role"] != known["role"]
        || state["recovery_only"] != true
        || ["funding_released", "secret_exposure_possible", "settled"]
            .iter()
            .any(|k| state[k] != false)
        || (!post
            && ["ready_sent", "peer_ready", "watch_installed"]
                .iter()
                .any(|k| state[k] != false))
        || (post && (state["watch_installed"] != true || !state["peer_ready"].is_boolean()))
        || private.keys().any(|k| {
            !([
                "signed_context_json",
                "local_author_pubkey",
                "negotiation_binding",
                "negotiation_keys",
                "local_secret",
                "recovery_origin",
                "terminal_controls",
                "terminal_attempts",
                "terminal_deliveries",
                "pre_ready_peer_abort",
                "private_peer_abort_ack",
            ]
            .contains(&k.as_str())
                || post
                    && ([
                        "private_peer_ready",
                        "private_peer_funding_notice",
                        "private_peer_abort",
                    ]
                    .contains(&k.as_str())
                        || k.starts_with("private_relay_attempt_")))
        })
        || runtime.keys().any(|k| {
            !([
                "control",
                "pre_ready_abort_sources",
                "private_abort_ack_sources",
            ]
            .contains(&k.as_str())
                || post
                    && ([
                        "local_ready_json",
                        "peer_ready_json",
                        "watch",
                        "watch_pause_causes",
                        "private_ready_sources",
                        "private_funding_notice_sources",
                        "private_abort_sources",
                    ]
                    .contains(&k.as_str())
                        || k.starts_with("private_relay_delivery_")))
        })
    {
        return Err(invalid());
    }
    if post {
        validate_post_ready_unreleased(snapshot, context, actor, now)?;
        crate::inventory_private_history::validate(snapshot, context, actor, now)?;
    }
    let control = crate::state::BrowserSwapState::recover(
        context,
        actor,
        &snapshot["runtime"]["control"].to_string(),
    )?;
    if parse(&control.snapshot())?["state"] != *state {
        return Err(invalid());
    }
    let controls = &snapshot["private_material"]["terminal_controls"];
    let abort = &controls["ABORT"];
    fields(
        abort,
        &[
            "format",
            "kind",
            "inner_event_json",
            "prepared_at_utc",
            "source_revision",
            "source_epoch",
        ],
    )?;
    let raw = abort["inner_event_json"].as_str().ok_or_else(invalid)?;
    let event = parse(raw)?;
    let prepared = number(&abort["prepared_at_utc"])?;
    let checked = parse(&if post {
        crate::private_intake::validate_browser_local_abort(
            context,
            actor,
            snapshot["runtime"]["local_ready_json"]
                .as_str()
                .ok_or_else(invalid)?,
            raw,
            &prepared.to_string(),
        )?
    } else {
        crate::private_intake::validate_browser_pre_ready_abort(
            context,
            actor,
            raw,
            &prepared.to_string(),
        )?
    })?;
    if abort["format"]
        != if post {
            "purity-browser-terminal-control-v1"
        } else {
            "purity-browser-pre-ready-abort-v1"
        }
        || abort["kind"] != "ABORT"
        || prepared > now
    {
        return Err(invalid());
    }
    let outbox = snapshot["outbox"].as_array().ok_or_else(invalid)?;
    if outbox.iter().any(|a| {
        !(matches!(a["kind"].as_str(), Some("ABORT" | "ABORT_ACK")) || post && a["kind"] == "READY")
    }) {
        return Err(invalid());
    }
    let actions: Vec<_> = outbox.iter().filter(|a| a["kind"] == "ABORT").collect();
    if actions.len() != 1
        || actions[0]["action_id"]
            != format!(
                "{}:ABORT",
                checked["inner_event_id"].as_str().ok_or_else(invalid)?
            )
        || actions[0]["payload"] != json!({"inner_event_json":raw})
    {
        return Err(invalid());
    }
    let mut review = json!({"format":if post { "purity-browser-post-ready-unreleased-inventory-review-v1" } else { "purity-browser-unreleased-inventory-review-v1" }, "trade_id":known["trade_id"], "agreement_id":known["agreement_id"], "accept_event_id":signed["accept"]["event_id"], "local_author_pubkey":actor, "local_role":known["role"], "abort_event_id":event["event_id"], "abort_json":raw, "abort_source_revision":abort["source_revision"], "abort_source_epoch":abort["source_epoch"], "state_digest":digest("Purity/LocalRecoveryState/v1",snapshot)?, "source_digest":digest("Purity/BrowserUnreleasedInventorySource/v1",snapshot)?, "origin":snapshot["private_material"]["recovery_origin"], "checked_at_utc":now.to_string(), "expires_at_utc":now.checked_add(30).ok_or_else(invalid)?.to_string()});
    if post {
        review["ready_json"] = snapshot["runtime"]["local_ready_json"].clone();
    }
    resolution_bound(context, &review, &known)?;
    Ok((context.into(), review))
}

#[wasm_bindgen]
pub fn browser_unreleased_inventory_resolution_request(
    snapshot_json: &str,
    ledger_json: &str,
    binding_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = number(&Value::String(now_utc.into()))?;
    let (context, review) = unreleased_review(&parse(snapshot_json)?, now)?;
    request(&context, &review, ledger_json, binding_json, now)
}

#[wasm_bindgen]
pub fn prepare_browser_unreleased_inventory_resolution(
    snapshot_json: &str,
    ledger_json: &str,
    record_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = number(&Value::String(now_utc.into()))?;
    let (context, current) = unreleased_review(&parse(snapshot_json)?, now)?;
    let record = parse(record_json)?;
    let body = &record["body"];
    let mut previous = body["review"].clone();
    let mut fresh = current;
    for key in ["checked_at_utc", "expires_at_utc"] {
        previous.as_object_mut().ok_or_else(invalid)?.remove(key);
        fresh.as_object_mut().ok_or_else(invalid)?.remove(key);
    }
    if body["context_json"] != context
        || previous != fresh
        || now < number(&body["issued_at_utc"])?
        || now > number(&body["expires_at_utc"])?
    {
        return Err(invalid());
    }
    crate::order_ledger::prepare_resolution(ledger_json, record_json, now)
}
