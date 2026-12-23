use crate::{
    recovery_authorization::{counter, fields, hash, number, validate_review},
    recovery_keys::commitment,
    transactions::{decode, Context},
};
use purity_swap::RecoveryKeyProof;
use purity_wire::{canonical, parse_local_strict, tagged};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser watch resume authorization")
}
fn no_permission(value: &Value) -> Result<(), JsValue> {
    for key in [
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
        "watch_reactivation_authorized",
    ] {
        if value[key] != false {
            return Err(invalid());
        }
    }
    Ok(())
}
fn public_only(value: &Value) -> Result<(), JsValue> {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if [
                    "secret_hex",
                    "raw",
                    "raw_hex",
                    "unsigned_tx_hex",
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
            for child in items {
                public_only(child)?;
            }
        }
        _ => {}
    }
    Ok(())
}
fn array(value: &Value, max: usize) -> Result<&[Value], JsValue> {
    let items = value.as_array().ok_or_else(invalid)?;
    if items.len() > max {
        return Err(invalid());
    }
    Ok(items)
}
fn tip(value: &Value, profile: &Value) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "profile",
            "chain",
            "network",
            "source",
            "tip_hash",
            "height",
            "mtp",
            "block_time",
            "chainwork",
            "observed_at_utc",
            "funds_authorized",
        ],
    )?;
    if value["profile"] != *profile
        || !matches!(value["chain"].as_str(), Some("bitcoin" | "purity"))
        || value["network"] != "regtest"
        || !matches!(
            value["source"].as_str(),
            Some("browser_header_proof" | "electrum")
        )
        || value["funds_authorized"] != false
    {
        return Err(invalid());
    }
    for key in ["tip_hash", "chainwork"] {
        hash(&value[key])?;
    }
    for key in ["height", "mtp", "block_time", "observed_at_utc"] {
        number(&value[key])?;
    }
    Ok(())
}
fn at_tip(value: &Value, tip: &Value) -> Result<(), JsValue> {
    for (key, expected) in [
        ("tip_hash", "tip_hash"),
        ("tip_height", "height"),
        ("tip_chainwork", "chainwork"),
    ] {
        if value[key] != tip[expected] {
            return Err(invalid());
        }
    }
    Ok(())
}
fn script_match(value: &Value, script: &Value) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "txid",
            "vout",
            "amount_sat",
            "script_pubkey",
            "creation_height",
            "creation_block_hash",
            "is_coinbase",
            "confirmations",
            "chain_status",
            "spend",
        ],
    )?;
    hash(&value["txid"])?;
    hash(&value["creation_block_hash"])?;
    if number(&value["vout"])? > u64::from(u32::MAX)
        || number(&value["creation_height"])? == 0
        || value["script_pubkey"] != *script
        || !value["is_coinbase"].is_boolean()
    {
        return Err(invalid());
    }
    number(&value["amount_sat"])?;
    number(&value["confirmations"])?;
    match value["chain_status"].as_str() {
        Some("no_confirmed_spend") if value["spend"].is_null() => {}
        Some("spent") => {
            let spend = &value["spend"];
            fields(spend, &["txid", "block_hash", "height", "confirmations"])?;
            hash(&spend["txid"])?;
            hash(&spend["block_hash"])?;
            if number(&spend["height"])? == 0 || number(&spend["confirmations"])? == 0 {
                return Err(invalid());
            }
        }
        _ => return Err(invalid()),
    }
    Ok(())
}
fn discovery(
    value: &Value,
    profile: &Value,
    script: &Value,
    source: Option<&Value>,
) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "profile",
            "network",
            "source",
            "start_height",
            "tip_hash",
            "tip_height",
            "tip_chainwork",
            "observed_at_utc",
            "checked_at_utc",
            "expires_at_utc",
            "matches",
            "mempool_status",
            "utxo_status",
            "funds_authorized",
        ],
    )?;
    if value["profile"] != *profile
        || value["network"] != "regtest"
        || !matches!(
            value["source"].as_str(),
            Some("browser_header_proof" | "electrum")
        )
        || source.is_some_and(|source| value["source"] != *source)
        || value["start_height"] != "1"
        || value["mempool_status"] != "unknown"
        || value["utxo_status"] != "unknown"
        || value["funds_authorized"] != false
    {
        return Err(invalid());
    }
    hash(&value["tip_hash"])?;
    hash(&value["tip_chainwork"])?;
    number(&value["tip_height"])?;
    let at = number(&value["checked_at_utc"])?;
    let observed = number(&value["observed_at_utc"])?;
    let expires = number(&value["expires_at_utc"])?;
    if observed > at || at > expires || expires <= observed {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    for item in array(&value["matches"], 256)? {
        script_match(item, script)?;
        if !seen.insert((
            item["txid"].clone().to_string(),
            item["vout"].clone().to_string(),
        )) {
            return Err(invalid());
        }
    }
    Ok(())
}
pub(super) fn watch(
    value: &Value,
    actor: &str,
    terms: &Value,
    scripts: &[Value; 2],
) -> Result<(), JsValue> {
    watch_state(value, actor, terms, scripts)?;
    if value["paused"] != true {
        return Err(invalid());
    }
    Ok(())
}
pub(super) fn watch_state(
    value: &Value,
    actor: &str,
    terms: &Value,
    scripts: &[Value; 2],
) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "format",
            "local_author_pubkey",
            "round",
            "paused",
            "checked_at_utc",
            "legs",
        ],
    )?;
    if value["format"] != "purity-browser-watch-v1"
        || value["local_author_pubkey"] != actor
        || !value["paused"].is_boolean()
    {
        return Err(invalid());
    }
    number(&value["round"])?;
    number(&value["checked_at_utc"])?;
    fields(&value["legs"], &["first", "second"])?;
    for (index, name) in ["first", "second"].iter().enumerate() {
        let leg = &value["legs"][name];
        let script = &scripts[index];
        fields(
            leg,
            &[
                "chain_profile",
                "script_pubkey",
                "birthday_height",
                "birthday_block_hash",
                "last",
                "known_outputs",
                "known_spends",
                "error",
                "reorg_seen",
            ],
        )?;
        if leg["chain_profile"] != terms[name]["chain_profile"]
            || leg["script_pubkey"] != *script
            || leg["birthday_height"] != "1"
            || !leg["reorg_seen"].is_boolean()
            || !leg["error"].is_null() && leg["error"] != "CHAIN_READ_FAILED"
        {
            return Err(invalid());
        }
        if !leg["birthday_block_hash"].is_null() {
            hash(&leg["birthday_block_hash"])?;
        }
        let mut outputs = BTreeSet::new();
        for out in array(&leg["known_outputs"], 256)? {
            fields(
                out,
                &[
                    "txid",
                    "vout",
                    "amount_sat",
                    "script_pubkey",
                    "creation_height",
                    "creation_block_hash",
                    "is_coinbase",
                ],
            )?;
            hash(&out["txid"])?;
            hash(&out["creation_block_hash"])?;
            number(&out["amount_sat"])?;
            if number(&out["vout"])? > u64::from(u32::MAX)
                || number(&out["creation_height"])? == 0
                || out["script_pubkey"] != *script
                || !out["is_coinbase"].is_boolean()
                || !outputs.insert((
                    out["txid"].to_string(),
                    out["vout"].to_string(),
                    out["creation_block_hash"].to_string(),
                ))
            {
                return Err(invalid());
            }
        }
        let mut spends = BTreeSet::new();
        for spend in array(&leg["known_spends"], 256)? {
            let mut names = vec![
                "outpoint_txid",
                "outpoint_vout",
                "txid",
                "block_hash",
                "height",
            ];
            if spend.get("first_tip").is_some() {
                names.push("first_tip");
            }
            fields(spend, &names)?;
            if let Some(tip) = spend.get("first_tip") {
                fields(
                    tip,
                    &["tip_hash", "tip_height", "tip_chainwork", "observed_at_utc"],
                )?;
                hash(&tip["tip_hash"])?;
                hash(&tip["tip_chainwork"])?;
                if number(&tip["tip_height"])? < number(&spend["height"])?
                    || number(&tip["observed_at_utc"])? > number(&value["checked_at_utc"])?
                {
                    return Err(invalid());
                }
            }
            for key in ["outpoint_txid", "txid", "block_hash"] {
                hash(&spend[key])?;
            }
            let outpoint_txid = spend["outpoint_txid"].to_string();
            let outpoint_vout = spend["outpoint_vout"].to_string();
            if number(&spend["outpoint_vout"])? > u64::from(u32::MAX)
                || number(&spend["height"])? == 0
                || !outputs
                    .iter()
                    .any(|o| o.0 == outpoint_txid && o.1 == outpoint_vout)
                || !spends.insert((
                    spend["outpoint_txid"].to_string(),
                    spend["outpoint_vout"].to_string(),
                    spend["txid"].to_string(),
                    spend["block_hash"].to_string(),
                ))
            {
                return Err(invalid());
            }
        }
        if !leg["last"].is_null() {
            discovery(&leg["last"], &leg["chain_profile"], script, None)?;
        }
    }
    Ok(())
}
fn pause_causes(value: &Value, watch: &Value, at: u64) -> Result<(), JsValue> {
    let causes = array(value, 24)?;
    if causes.is_empty() {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    for cause in causes {
        fields(
            cause,
            &["reason", "leg", "round", "observed_at_utc", "tip_hash"],
        )?;
        if !matches!(
            cause["reason"].as_str(),
            Some(
                "CHAIN_READ_FAILED"
                    | "CHAIN_REORG"
                    | "RECOVERY_ISOLATION"
                    | "FUNDING_CONFIRMATION_LOST"
                    | "UNAGREED_SPEND"
            )
        ) || !matches!(cause["leg"].as_str(), Some("first" | "second"))
            && !cause["leg"].is_null()
            || cause["reason"] == "RECOVERY_ISOLATION" && !cause["leg"].is_null()
            || matches!(
                cause["reason"].as_str(),
                Some("CHAIN_READ_FAILED" | "FUNDING_CONFIRMATION_LOST" | "UNAGREED_SPEND")
            ) && cause["leg"].is_null()
            || cause["leg"].is_null() && !cause["tip_hash"].is_null()
            || number(&cause["round"])? > number(&watch["round"])?
            || number(&cause["observed_at_utc"])? > at
            || !seen.insert((cause["reason"].to_string(), cause["leg"].to_string()))
        {
            return Err(invalid());
        }
        if !cause["tip_hash"].is_null() {
            hash(&cause["tip_hash"])?;
        }
    }
    Ok(())
}
const BUDGETS: [&str; 6] = [
    "mtp_advance",
    "mtp_lag",
    "confirmation_budget",
    "observation_budget",
    "reorg_margin",
    "fee_bump_margin",
];
fn risk(
    value: &Value,
    review: &Value,
    terms: &Value,
    watch: &Value,
    at: u64,
    expires: u64,
    unfunded: bool,
) -> Result<(), JsValue> {
    fields(
        value,
        &[
            "format",
            "decision",
            "policy",
            "checked_at_utc",
            "expires_at_utc",
            "chains",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "watch_reactivation_authorized",
        ],
    )?;
    no_permission(value)?;
    let checked = number(&value["checked_at_utc"])?;
    if value["format"] != "purity-browser-watch-risk-assessment-v1"
        || value["decision"] != "passes_declared_fixed_path_watch_assumptions"
        || checked < at
        || checked > expires
        || checked.checked_add(30) != Some(number(&value["expires_at_utc"])?)
    {
        return Err(invalid());
    }
    let policy = &value["policy"];
    fields(
        policy,
        &[
            "format",
            "max_first_amount",
            "max_second_amount",
            "max_clock_uncertainty",
            "first",
            "second",
        ],
    )?;
    if policy["format"] != "purity-browser-watch-risk-policy-v1"
        || number(&policy["max_first_amount"])? < number(&terms["first"]["amount"])?
        || number(&policy["max_second_amount"])? < number(&terms["second"]["amount"])?
        || number(&policy["max_clock_uncertainty"])?
            < number(&terms["risk"]["clock_uncertainty_seconds"])?
    {
        return Err(invalid());
    }
    fields(&value["chains"], &["first", "second"])?;
    for name in ["first", "second"] {
        let p = &policy[name];
        let c = &value["chains"][name];
        let original = &review["chains"][name];
        let leg = &terms[name];
        let saved = &watch["legs"][name];
        fields(
            p,
            &[
                "min_confirmations",
                "min_chainwork_delta",
                "mtp_advance",
                "mtp_lag",
                "confirmation_budget",
                "observation_budget",
                "reorg_margin",
                "fee_bump_margin",
                "max_age",
                "require_replacement",
                "fee_policy",
            ],
        )?;
        let signed = terms["risk"]["chains"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .find(|v| v["chain_profile"] == leg["chain_profile"])
            .ok_or_else(invalid)?;
        for key in ["min_confirmations", "min_chainwork_delta"] {
            if number(&p[key])? < number(&signed[key])? {
                return Err(invalid());
            }
        }
        let mut required = 30u64
            .checked_add(number(&policy["max_clock_uncertainty"])?)
            .ok_or_else(invalid)?;
        for key in BUDGETS {
            let n = number(&p[key])?;
            if n < number(&signed[format!("{key}_seconds")])? {
                return Err(invalid());
            }
            required = required.checked_add(n).ok_or_else(invalid)?;
        }
        if number(&p["min_confirmations"])? == 0
            || number(&p["confirmation_budget"])? == 0
            || number(&p["observation_budget"])? == 0
            || !(1..=30).contains(&number(&p["max_age"])?)
            || !p["require_replacement"].is_boolean()
            || signed["require_replacement"] == true && p["require_replacement"] != true
            || p["require_replacement"] == true && original["pool"]["rbf"] != "always"
        {
            return Err(invalid());
        }
        fields(
            c,
            &[
                "tip",
                "birthday",
                "discovery",
                "funding_proof",
                "fee_hint",
                "required_seconds",
                "refund_locktime",
            ],
        )?;
        tip(&c["tip"], &leg["chain_profile"])?;
        for key in [
            "profile",
            "chain",
            "network",
            "source",
            "tip_hash",
            "height",
            "mtp",
            "block_time",
            "chainwork",
            "funds_authorized",
        ] {
            if c["tip"][key] != original["tip"][key] {
                return Err(invalid());
            }
        }
        if number(&c["required_seconds"])? != required
            || c["refund_locktime"] != leg["refund_locktime"]
        {
            return Err(invalid());
        }
        let observed = number(&c["tip"]["observed_at_utc"])?;
        if observed < at
            || observed > expires
            || checked > observed.saturating_add(number(&p["max_age"])?)
        {
            return Err(invalid());
        }
        let upper = checked
            .max(observed)
            .checked_add(number(&policy["max_clock_uncertainty"])?)
            .ok_or_else(invalid)?;
        let lock = number(&leg["refund_locktime"])?;
        if upper.checked_add(required).ok_or_else(invalid)? >= lock
            || number(&c["tip"]["mtp"])?
                .checked_add(required)
                .ok_or_else(invalid)?
                >= lock
            || unfunded && upper >= number(&terms["deadlines"]["first_funding_utc"])?
            || review["role"] == "Initiator"
                && review["preserved_state"]["secret_exposure_possible"] == false
                && upper >= number(&terms["deadlines"]["latest_reveal_utc"])?
        {
            return Err(invalid());
        }
        fields(&c["birthday"], &["profile", "height", "block_hash"])?;
        hash(&c["birthday"]["block_hash"])?;
        if c["birthday"]["profile"] != leg["chain_profile"]
            || c["birthday"]["height"] != saved["birthday_height"]
        {
            return Err(invalid());
        }
        discovery(
            &c["discovery"],
            &leg["chain_profile"],
            &saved["script_pubkey"],
            Some(&c["tip"]["source"]),
        )?;
        at_tip(&c["discovery"], &c["tip"])?;
        if number(&c["discovery"]["observed_at_utc"])? != observed
            || number(&c["discovery"]["checked_at_utc"])? < checked
            || number(&c["discovery"]["checked_at_utc"])? > expires
            || number(&c["discovery"]["checked_at_utc"])?
                > observed.saturating_add(number(&p["max_age"])?)
        {
            return Err(invalid());
        }
        if unfunded {
            if !c["funding_proof"].is_null() || c["discovery"]["matches"] != json!([]) {
                return Err(invalid());
            }
        } else {
            funding(
                &c["funding_proof"],
                &original["contract"],
                &c["tip"],
                leg,
                &saved["script_pubkey"],
                p,
            )?;
            let contract = &original["contract"];
            if !matches!(
                contract["status"].as_str(),
                Some("confirmed_no_confirmed_spend" | "confirmed_spent")
            ) {
                return Err(invalid());
            }
            for part in ["contract", "pool_contract"] {
                let spend = &original[part]["spend"];
                if !spend.is_null()
                    && (spend["agreed_payment"] != true
                        || !matches!(spend["branch"].as_str(), Some("redeem" | "refund")))
                {
                    return Err(invalid());
                }
            }
        }
        let fee = &p["fee_policy"];
        let hint = &c["fee_hint"];
        fields(
            fee,
            &[
                "target_blocks",
                "min_sat_per_kvb",
                "max_sat_per_kvb",
                "require_estimate",
            ],
        )?;
        let floor = number(&fee["min_sat_per_kvb"])?;
        let ceiling = number(&fee["max_sat_per_kvb"])?;
        if !(1..=1008).contains(&number(&fee["target_blocks"])?)
            || floor == 0
            || floor > ceiling
            || ceiling > 2_100_000_000_000_000
            || !fee["require_estimate"].is_boolean()
        {
            return Err(invalid());
        }
        let electrum = c["tip"]["source"] == "electrum";
        let mut hint_fields = vec![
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
        let expected_source = if electrum {
            "electrum_fee_quote"
        } else {
            hint_fields.extend(["mempool_min_sat_per_kvb", "relay_min_sat_per_kvb"]);
            "core_fee_policy_hint"
        };
        fields(hint, &hint_fields)?;
        at_tip(hint, &c["tip"])?;
        if hint["source"] != expected_source
            || hint["requested_blocks"] != fee["target_blocks"]
            || hint["tip_mtp"] != c["tip"]["mtp"]
            || hint["funds_authorized"] != false
            || hint["broadcast_authorized"] != false
            || hint["secret_exposure_authorized"] != false
            || !electrum
                && (number(&hint["mempool_min_sat_per_kvb"])? > ceiling
                    || number(&hint["relay_min_sat_per_kvb"])? > ceiling)
        {
            return Err(invalid());
        }
        if hint["estimate"].is_null() {
            if fee["require_estimate"] == true {
                return Err(invalid());
            }
        } else {
            fields(&hint["estimate"], &["blocks", "sat_per_kvb"])?;
            if !(1..=1008).contains(&number(&hint["estimate"]["blocks"])?)
                || number(&hint["estimate"]["sat_per_kvb"])? == 0
                || number(&hint["estimate"]["sat_per_kvb"])? > ceiling
            {
                return Err(invalid());
            }
        }
    }
    Ok(())
}
fn funding(
    proof: &Value,
    contract: &Value,
    tip: &Value,
    leg: &Value,
    script: &Value,
    policy: &Value,
) -> Result<(), JsValue> {
    fields(
        proof,
        &[
            "profile",
            "txid",
            "block_hash",
            "height",
            "confirmations",
            "tip_hash",
            "chainwork_delta",
            "outputs",
            "utxo_status",
            "funds_authorized",
        ],
    )?;
    for key in ["txid", "block_hash", "tip_hash"] {
        hash(&proof[key])?;
    }
    let confirmations = number(&proof["confirmations"])?;
    if proof["profile"] != leg["chain_profile"]
        || proof["txid"] != contract["outpoint_txid"]
        || proof["block_hash"] != contract["funding"]["creation_block_hash"]
        || proof["height"] != contract["funding"]["creation_height"]
        || proof["tip_hash"] != tip["tip_hash"]
        || proof["utxo_status"] != "unknown"
        || proof["funds_authorized"] != false
        || confirmations < number(&policy["min_confirmations"])?
        || number(&tip["height"])?
            .checked_sub(number(&proof["height"])?)
            .and_then(|v| v.checked_add(1))
            != Some(confirmations)
    {
        return Err(invalid());
    }
    // Native inclusion proofs encode cumulative work as fixed-width big-endian hex.
    hash(&proof["chainwork_delta"])?;
    let work = proof["chainwork_delta"].as_str().ok_or_else(invalid)?;
    let minimum = format!("{:064x}", number(&policy["min_chainwork_delta"])?);
    if work < minimum.as_str() {
        return Err(invalid());
    }
    let mut matched = false;
    let mut seen = BTreeSet::new();
    for output in array(&proof["outputs"], 256)? {
        fields(output, &["vout", "amount_sat", "script_pubkey"])?;
        number(&output["amount_sat"])?;
        let script_bytes = output["script_pubkey"].as_str().ok_or_else(invalid)?;
        if number(&output["vout"])? > u64::from(u32::MAX)
            || !seen.insert(output["vout"].to_string())
            || script_bytes.len() > 20_000
            || script_bytes.len() % 2 != 0
            || !script_bytes
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid());
        }
        if output["vout"] == contract["outpoint_vout"]
            && output["amount_sat"] == leg["amount"]
            && output["script_pubkey"] == *script
        {
            matched = true;
        }
    }
    if !matched {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn validate(context: &str, actor: &str, raw: &str) -> Result<Value, JsValue> {
    if raw.len() > 1_048_576 {
        return Err(invalid());
    }
    let record = parse_local_strict(raw.as_bytes()).map_err(|_| invalid())?;
    fields(&record, &["body", "context", "key_proof"])?;
    public_only(&record)?;
    let body = &record["body"];
    fields(
        body,
        &[
            "kind",
            "nonce",
            "watch_review",
            "risk",
            "origin",
            "keys",
            "deadlines_utc",
            "reviewed_at_utc",
            "expires_at_utc",
            "new_trades_allowed",
        ],
    )?;
    let known = commitment(context, actor)?;
    let signed: Context = decode(context)?;
    let agreement = signed.agreement()?;
    let terms = agreement.validated().terms();
    if body["kind"] != "browser-watch-resume-authorization-v1"
        || body["new_trades_allowed"] != false
        || body["keys"] != known["keys"]
        || body["deadlines_utc"] != terms["deadlines"]
    {
        return Err(invalid());
    }
    hash(&body["nonce"])?;
    hash(&record["context"])?;
    let at = number(&body["reviewed_at_utc"])?;
    let expires = number(&body["expires_at_utc"])?;
    if at.checked_add(30) != Some(expires) {
        return Err(invalid());
    }
    fields(
        &body["origin"],
        &["format", "source_revision", "source_epoch", "state_digest"],
    )?;
    if body["origin"]["format"] != "purity-browser-recovery-origin-v1" {
        return Err(invalid());
    }
    hash(&body["origin"]["state_digest"])?;
    let watch_review = &body["watch_review"];
    fields(
        watch_review,
        &[
            "format",
            "scope",
            "review",
            "preserved_watch",
            "pause_causes",
            "watch_reactivation_authorized",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "new_trades_allowed",
        ],
    )?;
    no_permission(watch_review)?;
    let unfunded = watch_review["scope"] == "locally-unfunded";
    if watch_review["format"] != "purity-browser-watch-resume-review-v1"
        || !unfunded && watch_review["scope"] != "funded"
        || watch_review["new_trades_allowed"] != false
        || unfunded
            != (watch_review["review"]["format"] == "purity-browser-unfunded-recovery-review-v1")
    {
        return Err(invalid());
    }
    validate_review(
        context,
        actor,
        &watch_review["review"],
        &body["origin"],
        at,
        expires,
    )?;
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
    watch(&watch_review["preserved_watch"], actor, terms, &scripts)?;
    if number(&watch_review["preserved_watch"]["checked_at_utc"])? > at {
        return Err(invalid());
    }
    pause_causes(
        &watch_review["pause_causes"],
        &watch_review["preserved_watch"],
        at,
    )?;
    risk(
        &body["risk"],
        &watch_review["review"],
        terms,
        &watch_review["preserved_watch"],
        at,
        expires,
        unfunded,
    )?;
    let digest = hex::encode(tagged(
        "Purity/LocalWatchResumeAuthorization/v1",
        &canonical(body).map_err(|_| invalid())?,
    ));
    if record["context"] != digest {
        return Err(invalid());
    }
    let proof: RecoveryKeyProof =
        serde_json::from_value(record["key_proof"].clone()).map_err(|_| invalid())?;
    proof
        .verify(&digest, &known["keys"])
        .map_err(|_| invalid())?;
    Ok(record)
}

#[wasm_bindgen]
pub fn validate_browser_watch_resume_authorization(
    context: &str,
    actor: &str,
    raw: &str,
    revision: &str,
    epoch: &str,
) -> Result<String, JsValue> {
    let record = validate(context, actor, raw)?;
    let review = &record["body"]["watch_review"]["review"];
    if counter(&review["journal_revision"])? >= counter(&json!(revision))?
        || counter(&review["writer_epoch"])? > counter(&json!(epoch))?
    {
        return Err(invalid());
    }
    let known = commitment(context, actor)?;
    Ok(json!({"format":"purity-browser-watch-resume-authorization-verified-v1", "context":record["context"], "trade_id":known["trade_id"], "agreement_id":known["agreement_id"], "role":known["role"], "scope":record["body"]["watch_review"]["scope"], "keys_verified":true, "watch_reactivation_authorized":false, "funds_authorized":false, "broadcast_authorized":false, "secret_exposure_authorized":false}).to_string())
}
