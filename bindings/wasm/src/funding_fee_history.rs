use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    funding_fees::{build_browser_funding_fee, finalize_browser_funding_fee},
    recovery_authorization::{counter, fields, hash, number},
    refund_history::{source, Source},
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native funding fee history")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn digest(tag: &str, body: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, body).map_err(|_| invalid())
}
fn entries(v: &Value, max: usize, nonempty: bool) -> Result<&Vec<Value>, JsValue> {
    let a = v.as_array().ok_or_else(invalid)?;
    if a.len() > max || nonempty && a.is_empty() {
        return Err(invalid());
    }
    Ok(a)
}
fn equal_fields(value: &Value, expected: &Value) -> Result<(), JsValue> {
    if expected
        .as_object()
        .ok_or_else(invalid)?
        .iter()
        .any(|(k, v)| value[k] != *v)
    {
        return Err(invalid());
    }
    Ok(())
}
fn outpoint<'a>(
    v: &'a Value,
    txid: &Value,
    vout: &Value,
    shared: &Value,
) -> Result<&'a Value, JsValue> {
    fields(
        v,
        &[
            "source",
            "txid",
            "vout",
            "tip_hash",
            "tip_height",
            "tip_mtp",
            "tip_chainwork",
            "node_version",
            "mempool_sequence",
            "rbf",
            "funds_authorized",
            "broadcast_authorized",
            "chain_utxo",
            "mempool_utxo",
            "spend",
        ],
    )?;
    equal_fields(v, shared)?;
    if v["source"] != "core_outpoint_hint" || v["txid"] != *txid || v["vout"] != *vout {
        return Err(invalid());
    }
    Ok(v)
}
fn spend(value: &Value, record: &Value, pool: &[Value]) -> Result<(), JsValue> {
    fields(value, &["txid", "wtxid", "raw_hex"])?;
    if value["txid"] != record["txid"]
        || value["wtxid"] != record["wtxid"]
        || value["raw_hex"] != record["signed_tx_hex"]
        || !pool.contains(&value["txid"])
    {
        return Err(invalid());
    }
    Ok(())
}

fn electrum_quote(
    src: &Source<'_>,
    r: &Value,
    record: &Value,
    prior: &[Value],
    terms: &Value,
    dispatch: bool,
) -> Result<(), JsValue> {
    let q = &r["quote"];
    let parameters = &record["parameters"];
    let increment = number(&r["min_fee_increment_sat"])?;
    let leg = text(&src.frozen["leg"])?;
    let tip = &q["tips"][leg];
    let expected_observation = json!({"status":"not_observed","txid":src.frozen["txid"],
        "wtxid":src.frozen["wtxid"],"tip_hash":tip["tip_hash"]});
    let cpfp = r["kind"] == "CPFP";
    if !q["ancestors"].is_null()
        || !q["package_hint"].is_null()
        || q["funding_observation"] != expected_observation
        || !cpfp
            && (!q["change"].is_null()
                || if dispatch {
                    number(&parameters["min_fee_increment_sat"])? > increment
                } else {
                    parameters["min_fee_increment_sat"] != r["min_fee_increment_sat"]
                })
    {
        return Err(invalid());
    }
    let request = parse(src.request)?;
    let height = number(&tip["height"])?;
    let opposite_height =
        number(&q["tips"][if leg == "first" { "second" } else { "first" }]["height"])?;
    let depth = number(&request["policy"]["min_root_depth"])?;
    let inputs = entries(&request["funding"]["inputs"], 128, true)?;
    let outputs = entries(&q["inputs"], inputs.len(), true)?;
    let locators = entries(&r["input_locators"], inputs.len(), true)?;
    if outputs.len() != inputs.len() || locators.len() != inputs.len() {
        return Err(invalid());
    }
    for ((input, locator), output) in inputs.iter().zip(locators).zip(outputs) {
        fields(
            locator,
            &[
                "root_height",
                "root_vout",
                "outpoint_txid",
                "outpoint_vout",
                "steps",
            ],
        )?;
        fields(
            output,
            &[
                "txid",
                "vout",
                "amount_sat",
                "script_pubkey",
                "creation_height",
                "creation_block_hash",
                "confirmations",
                "is_coinbase",
            ],
        )?;
        let root = number(&locator["root_height"])?;
        let creation = number(&output["creation_height"])?;
        let steps = entries(&locator["steps"], 128, false)?;
        hash(&output["creation_block_hash"])?;
        if root == 0
            || root > height
            || root > opposite_height
            || height - root + 1 < depth
            || opposite_height - root + 1 < depth
            || number(&locator["root_vout"])? > u64::from(u32::MAX)
            || locator["outpoint_txid"] != input["txid"]
            || locator["outpoint_vout"] != input["vout"]
            || output["txid"] != input["txid"]
            || output["vout"] != input["vout"]
            || output["amount_sat"] != input["amount"]
            || output["script_pubkey"] != input["script_pubkey"]
            || creation < root
            || creation > height
            || number(&output["confirmations"])? != height - creation + 1
            || output["is_coinbase"] != steps.is_empty()
        {
            return Err(invalid());
        }
        let mut previous = root;
        for step in steps {
            fields(step, &["txid", "height", "next_output_vout"])?;
            hash(&step["txid"])?;
            let at = number(&step["height"])?;
            if at < previous
                || at > height
                || number(&step["next_output_vout"])? > u64::from(u32::MAX)
            {
                return Err(invalid());
            }
            previous = at;
        }
        if creation != previous
            || match steps.last() {
                None => locator["root_vout"] != output["vout"],
                Some(step) => {
                    step["txid"] != output["txid"] || step["next_output_vout"] != output["vout"]
                }
            }
        {
            return Err(invalid());
        }
    }
    let hint = &q["fee_hint"];
    let policy = &r["fee_policy"];
    fields(
        hint,
        &[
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
        ],
    )?;
    equal_fields(
        hint,
        &json!({"source":"electrum_fee_quote","requested_blocks":policy["target_blocks"],
        "tip_hash":tip["tip_hash"],"tip_height":tip["height"],"tip_mtp":tip["mtp"],"tip_chainwork":tip["chainwork"],
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false}),
    )?;
    let mut rate = number(&policy["min_sat_per_kvb"])?;
    let estimate = &hint["estimate"];
    if estimate.is_null() {
        if policy["require_estimate"] == true {
            return Err(invalid());
        }
    } else {
        fields(estimate, &["blocks", "sat_per_kvb"])?;
        let blocks = number(&estimate["blocks"])?;
        let value = number(&estimate["sat_per_kvb"])?;
        if blocks == 0
            || blocks > number(&policy["target_blocks"])?
            || value == 0
            || value > number(&policy["max_sat_per_kvb"])?
        {
            return Err(invalid());
        }
        rate = rate.max(value);
    }
    let increment = u128::from(increment);
    let size = u128::from(number(&record["max_vsize"])?);
    let old_fee = number(&record["frozen_funding_fee_sat"])?;
    let mut required = (u128::from(rate) * size).div_ceil(1000).max(increment);
    if cpfp {
        let total = inputs.iter().try_fold(0u64, |sum, input| {
            sum.checked_add(number(&input["amount"])?)
                .ok_or_else(invalid)
        })?;
        let change = total
            .checked_sub(number(&terms[leg]["amount"])?)
            .and_then(|n| n.checked_sub(old_fee))
            .filter(|n| *n >= 546)
            .ok_or_else(invalid)?;
        if q["change"]
            != json!({"txid":src.frozen["txid"],"wtxid":src.frozen["wtxid"],
            "vout":"1","amount_sat":change.to_string(),"script_pubkey":request["funding"]["change_script"]})
        {
            return Err(invalid());
        }
        let package = (u128::from(rate)
            * (size + u128::from(number(&record["frozen_funding_vsize"])?)))
        .div_ceil(1000);
        required = required.max(package.saturating_sub(u128::from(old_fee)));
    } else {
        required = required.max(u128::from(old_fee) + increment);
    }
    for candidate in prior.iter().filter(|c| c["review"]["kind"] == r["kind"]) {
        required = required.max(u128::from(number(&candidate["record"]["fee_sat"])?) + increment);
    }
    let cutoff = u128::from(number(
        &terms["deadlines"][if leg == "first" {
            "first_funding_utc"
        } else {
            "second_funding_utc"
        }],
    )?);
    let uncertainty = u128::from(number(&terms["risk"]["clock_uncertainty_seconds"])?);
    let at = u128::from(number(&r["reviewed_at_utc"])?);
    let fee = u128::from(number(&record["fee_sat"])?);
    if number(&q["effective_sat_per_kvb"])? != rate
        || u128::from(number(&q["required_fee_sat"])?) != required
        || if dispatch {
            fee < required
        } else {
            fee != required
        }
        || required > u128::from(number(&parameters["fee_cap"])?)
        || cpfp && at + uncertainty >= cutoff
        || r["termination"] == "CUTOFF_PASSED" && at < cutoff + uncertainty
    {
        return Err(invalid());
    }
    Ok(())
}

fn quote(
    src: &Source<'_>,
    r: &Value,
    record: &Value,
    prior: &[Value],
    dispatch: bool,
) -> Result<(), JsValue> {
    let q = &r["quote"];
    fields(
        q,
        &[
            "parameters",
            "required_fee_sat",
            "effective_sat_per_kvb",
            "max_vsize",
            "funding_observation",
            "tips",
            "pool",
            "inputs",
            "ancestors",
            "package_hint",
            "change",
            "fee_hint",
        ],
    )?;
    let p = &r["fee_policy"];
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
    let parameters = &record["parameters"];
    let size = number(&record["max_vsize"])?;
    let old_fee = number(&record["frozen_funding_fee_sat"])?;
    let old_size = number(&record["frozen_funding_vsize"])?;
    let increment = number(&r["min_fee_increment_sat"])?;
    if size == 0
        || size > 400_000
        || old_size == 0
        || old_size > 400_000
        || increment == 0
        || increment > number(&parameters["fee_cap"])?
        || q["max_vsize"] != record["max_vsize"]
        || q["parameters"] != *parameters
        || r["kind"] == "CPFP" && prior.iter().any(|c| c["review"]["kind"] == "CANCEL")
    {
        return Err(invalid());
    }
    let context = parse(src.context)?;
    let terms = &context["accept"]["payload"]["settlement"];
    let leg = text(&src.frozen["leg"])?;
    fields(&q["tips"], &["first", "second"])?;
    for l in ["first", "second"] {
        let tip = &q["tips"][l];
        fields(tip, &["profile", "tip_hash", "height", "mtp", "chainwork"])?;
        hash(&tip["tip_hash"])?;
        hash(&tip["chainwork"])?;
        number(&tip["mtp"])?;
        if tip["profile"] != terms[l]["chain_profile"] || number(&tip["height"])? == 0 {
            return Err(invalid());
        }
    }
    let tip = &q["tips"][leg];
    if q["pool"].is_null() {
        return electrum_quote(src, r, record, prior, terms, dispatch);
    }
    let tip_fields = json!({"tip_hash":tip["tip_hash"],"tip_height":tip["height"],"tip_mtp":tip["mtp"],"tip_chainwork":tip["chainwork"]});
    let pool = &q["pool"];
    fields(
        pool,
        &[
            "source",
            "tip_hash",
            "tip_height",
            "tip_mtp",
            "tip_chainwork",
            "node_version",
            "mempool_sequence",
            "rbf",
            "txids",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ],
    )?;
    equal_fields(pool, &tip_fields)?;
    number(&pool["mempool_sequence"])?;
    let version = if src.frozen["chain_profile"] == context["asset_limits"]["quote_chain_profile"] {
        "310100"
    } else {
        "290400"
    };
    let txids = entries(&pool["txids"], 256, false)?;
    for (i, id) in txids.iter().enumerate() {
        hash(id)?;
        if i > 0 && text(&txids[i - 1])? >= text(id)? {
            return Err(invalid());
        }
    }
    if pool["source"] != "core_mempool_snapshot_hint"
        || pool["node_version"] != version
        || pool["rbf"] != "always"
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ]
        .iter()
        .any(|k| pool[k] != false)
    {
        return Err(invalid());
    }
    let mut shared = tip_fields.clone();
    for key in ["node_version", "mempool_sequence", "rbf"] {
        shared[key] = pool[key].clone();
    }
    shared["funds_authorized"] = json!(false);
    shared["broadcast_authorized"] = json!(false);
    if q["funding_observation"]
        != json!({"status":"not_observed","txid":src.frozen["txid"],"wtxid":src.frozen["wtxid"],"tip_hash":tip["tip_hash"]})
    {
        return Err(invalid());
    }
    let mut known = BTreeMap::new();
    known.insert(text(&src.frozen["txid"])?, src.frozen);
    let mut children = BTreeMap::new();
    for c in prior {
        if c["review"]["kind"] == "CANCEL" {
            known.insert(text(&c["record"]["txid"])?, &c["record"]);
        } else {
            children.insert(text(&c["record"]["txid"])?, &c["record"]);
        }
    }
    let request = parse(src.request)?;
    let funding = &request["funding"];
    let inputs = entries(&funding["inputs"], 256, true)?;
    let hints = entries(&q["inputs"], inputs.len(), true)?;
    let locators = entries(&r["input_locators"], inputs.len(), true)?;
    if hints.len() != inputs.len() || locators.len() != inputs.len() {
        return Err(invalid());
    }
    let mut conflict = None;
    let mut total = 0u128;
    for ((input, hint), locator) in inputs.iter().zip(hints).zip(locators) {
        total += u128::from(number(&input["amount"])?);
        fields(
            locator,
            &[
                "root_height",
                "root_vout",
                "outpoint_txid",
                "outpoint_vout",
                "steps",
            ],
        )?;
        if locator["outpoint_txid"] != input["txid"]
            || locator["outpoint_vout"] != input["vout"]
            || number(&locator["root_height"])? == 0
            || number(&locator["root_vout"])? > u64::from(u32::MAX)
        {
            return Err(invalid());
        }
        for step in entries(&locator["steps"], 256, false)? {
            fields(step, &["txid", "height", "next_output_vout"])?;
            hash(&step["txid"])?;
            if number(&step["height"])? == 0
                || number(&step["next_output_vout"])? > u64::from(u32::MAX)
            {
                return Err(invalid());
            }
        }
        let h = outpoint(hint, &input["txid"], &input["vout"], &shared)?;
        let u = &h["chain_utxo"];
        fields(
            u,
            &["amount_sat", "script_pubkey", "confirmations", "coinbase"],
        )?;
        if u["amount_sat"] != input["amount"]
            || u["script_pubkey"] != input["script_pubkey"]
            || number(&u["confirmations"])? == 0
            || !u["coinbase"].is_boolean()
        {
            return Err(invalid());
        }
        if !h["spend"].is_null() {
            let id = text(&h["spend"]["txid"])?;
            spend(&h["spend"], known.get(id).ok_or_else(invalid)?, txids)?;
            if !h["mempool_utxo"].is_null() || conflict.is_some_and(|prev| prev != id) {
                return Err(invalid());
            }
            conflict = Some(id);
        } else if h["mempool_utxo"] != *u || conflict.is_some() {
            return Err(invalid());
        }
    }
    if let Some(id) = conflict {
        if hints.iter().any(|h| h["spend"]["txid"] != id) {
            return Err(invalid());
        }
    }
    let mut predecessor = None;
    let ancestors = &q["ancestors"];
    if r["kind"] == "CPFP" {
        if conflict != Some(text(&src.frozen["txid"])?) {
            return Err(invalid());
        }
        fields(
            ancestors,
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
                "funds_authorized",
                "broadcast_authorized",
                "base_fee_sat",
                "base_vsize",
                "ancestor_fee_sat",
                "ancestor_vsize",
                "ancestor_count",
            ],
        )?;
        equal_fields(ancestors, &shared)?;
        let count = number(&ancestors["ancestor_count"])?;
        let fee = number(&ancestors["ancestor_fee_sat"])?;
        let vsize = number(&ancestors["ancestor_vsize"])?;
        if ancestors["source"] != "core_mempool_ancestors_hint"
            || ancestors["txid"] != src.frozen["txid"]
            || number(&ancestors["base_fee_sat"])? != old_fee
            || number(&ancestors["base_vsize"])? != old_size
            || count == 0
            || count > 256
            || fee < old_fee
            || vsize < old_size
            || vsize > count * 1_000_000
            || count == 1 && (fee != old_fee || vsize != old_size)
        {
            return Err(invalid());
        }
        let change = outpoint(&q["change"], &src.frozen["txid"], &json!("1"), &shared)?;
        if !change["chain_utxo"].is_null() {
            return Err(invalid());
        }
        if change["spend"].is_null() {
            let amount = total
                .checked_sub(u128::from(number(&terms[leg]["amount"])?))
                .and_then(|n| n.checked_sub(u128::from(old_fee)))
                .ok_or_else(invalid)?;
            if change["mempool_utxo"]
                != json!({"amount_sat":amount.to_string(),"script_pubkey":funding["change_script"],"confirmations":"0","coinbase":false})
            {
                return Err(invalid());
            }
        } else {
            let c = *children
                .get(text(&change["spend"]["txid"])?)
                .ok_or_else(invalid)?;
            spend(&change["spend"], c, txids)?;
            if !change["mempool_utxo"].is_null() {
                return Err(invalid());
            }
            predecessor = Some((c, number(&c["fee_sat"])?, number(&c["vsize"])?));
        }
    } else {
        if !ancestors.is_null()
            || !q["change"].is_null()
            || if dispatch {
                number(&parameters["min_fee_increment_sat"])? > increment
            } else {
                parameters["min_fee_increment_sat"] != r["min_fee_increment_sat"]
            }
        {
            return Err(invalid());
        }
        if let Some(id) = conflict {
            let prev = *known.get(id).ok_or_else(invalid)?;
            predecessor = Some((
                prev,
                if id == text(&src.frozen["txid"])? {
                    old_fee
                } else {
                    number(&prev["fee_sat"])?
                },
                if id == text(&src.frozen["txid"])? {
                    old_size
                } else {
                    number(&prev["vsize"])?
                },
            ));
        }
    }
    let hint = &q["fee_hint"];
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
    equal_fields(hint, &tip_fields)?;
    if hint["source"] != "core_fee_policy_hint"
        || hint["requested_blocks"] != p["target_blocks"]
        || [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
        ]
        .iter()
        .any(|k| hint[k] != false)
    {
        return Err(invalid());
    }
    let mut rates = vec![
        number(&hint["mempool_min_sat_per_kvb"])?,
        number(&hint["relay_min_sat_per_kvb"])?,
    ];
    if hint["estimate"].is_null() {
        if p["require_estimate"] == true {
            return Err(invalid());
        }
    } else {
        fields(&hint["estimate"], &["blocks", "sat_per_kvb"])?;
        if number(&hint["estimate"]["blocks"])? == 0
            || number(&hint["estimate"]["blocks"])? > target
            || number(&hint["estimate"]["sat_per_kvb"])? == 0
        {
            return Err(invalid());
        }
        rates.push(number(&hint["estimate"]["sat_per_kvb"])?);
    }
    for n in rates {
        if n > cap {
            return Err(invalid());
        }
        rate = rate.max(n);
    }
    let mut required = (u128::from(rate) * u128::from(size)).div_ceil(1000);
    required = required.max(
        u128::from(increment)
            + if r["kind"] == "CANCEL" {
                u128::from(old_fee)
            } else {
                0
            },
    );
    if !ancestors.is_null() {
        let package = (u128::from(rate)
            * (u128::from(number(&ancestors["ancestor_vsize"])?) + u128::from(size)))
        .div_ceil(1000);
        required = required
            .max(package.saturating_sub(u128::from(number(&ancestors["ancestor_fee_sat"])?)));
    }
    if let Some((prev, fee, prev_size)) = predecessor {
        let pack = &q["package_hint"];
        fields(
            pack,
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
                "funds_authorized",
                "broadcast_authorized",
                "base_fee_sat",
                "package_fee_sat",
                "package_count",
            ],
        )?;
        equal_fields(pack, &shared)?;
        let package_fee = number(&pack["package_fee_sat"])?;
        let count = number(&pack["package_count"])?;
        if pack["source"] != "core_mempool_package_hint"
            || pack["txid"] != prev["txid"]
            || number(&pack["base_fee_sat"])? != fee
            || package_fee < fee
            || count == 0
            || count > 256
            || prev_size == 0
        {
            return Err(invalid());
        }
        required = required
            .max(u128::from(package_fee) + u128::from(increment))
            .max(u128::from(fee) * u128::from(size) / u128::from(prev_size) + 1);
    } else if !q["package_hint"].is_null() {
        return Err(invalid());
    }
    for c in prior.iter().filter(|c| c["review"]["kind"] == r["kind"]) {
        required =
            required.max(u128::from(number(&c["record"]["fee_sat"])?) + u128::from(increment));
    }
    let cutoff = u128::from(number(
        &terms["deadlines"][if leg == "first" {
            "first_funding_utc"
        } else {
            "second_funding_utc"
        }],
    )?);
    let uncertainty = u128::from(number(&terms["risk"]["clock_uncertainty_seconds"])?);
    let at = u128::from(number(&r["reviewed_at_utc"])?);
    let recorded_fee = u128::from(number(&record["fee_sat"])?);
    if number(&q["effective_sat_per_kvb"])? != rate
        || u128::from(number(&q["required_fee_sat"])?) != required
        || if dispatch {
            recorded_fee < required
        } else {
            recorded_fee != required
        }
        || required > u128::from(number(&parameters["fee_cap"])?)
        || r["kind"] == "CPFP" && at + uncertainty >= cutoff
        || r["termination"] == "CUTOFF_PASSED" && at < cutoff + uncertainty
    {
        return Err(invalid());
    }
    Ok(())
}
fn review(
    snapshot: &Value,
    src: &Source<'_>,
    r: &Value,
    revision: u64,
    epoch: u64,
    dispatch: bool,
) -> Result<(), JsValue> {
    let mut keys = vec![
        "format",
        "trade_id",
        "agreement_id",
        "local_author_pubkey",
        "leg",
        "journal_revision",
        "writer_epoch",
        "state_digest",
        "nonce",
        "kind",
        "termination",
        "quote",
        "input_locators",
        "fee_policy",
        "max_quote_age_seconds",
        "min_fee_increment_sat",
        "reviewed_at_utc",
        "expires_at_utc",
    ];
    if dispatch {
        keys.extend(["candidate_context", "max_fee_sat"]);
    }
    fields(r, &keys)?;
    hash(&r["state_digest"])?;
    hash(&r["nonce"])?;
    let at = number(&r["reviewed_at_utc"])?;
    let expires = number(&r["expires_at_utc"])?;
    let age = number(&r["max_quote_age_seconds"])?;
    if r["format"]
        != if dispatch {
            "purity-browser-funding-fee-dispatch-v1"
        } else {
            "purity-browser-funding-fee-review-v1"
        }
        || r["trade_id"] != snapshot["trade_id"]
        || r["agreement_id"] != snapshot["agreement_id"]
        || r["local_author_pubkey"] != src.actor
        || r["leg"] != src.frozen["leg"]
        || counter(&r["journal_revision"])? >= revision
        || counter(&r["writer_epoch"])? > epoch
        || age == 0
        || age > 30
        || expires < at
        || expires - at > age
        || !matches!(text(&r["kind"])?, "CPFP" | "CANCEL")
        || r["kind"] == "CPFP" && !r["termination"].is_null()
        || r["kind"] == "CANCEL"
            && !matches!(text(&r["termination"])?, "LOCAL_ABORT" | "CUTOFF_PASSED")
    {
        return Err(invalid());
    }
    Ok(())
}
#[wasm_bindgen]
pub fn validate_browser_funding_fee_history(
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
    let rev = counter(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    let parsed = input.read(parse)?;
    let snapshot = parsed.as_ref();
    let src = source(snapshot, rev, ep, false)?;
    let private = &snapshot["private_material"];
    let allowed = [
        "funding_fee_candidates",
        "funding_fee_termination",
        "funding_fee_attempts",
        "funding_fee_deliveries",
    ];
    for (section, allow) in [
        (snapshot, false),
        (&snapshot["runtime"], false),
        (private, true),
    ] {
        if section
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .any(|k| k.starts_with("funding_fee_") && (!allow || !allowed.contains(&k.as_str())))
        {
            return Err(invalid());
        }
    }
    let candidates = entries(&private["funding_fee_candidates"], 128, true)?;
    let mut contexts = BTreeSet::new();
    let mut previous = 0;
    for (index, c) in candidates.iter().enumerate() {
        fields(c, &["review", "context", "record", "signatures"])?;
        let r = &c["review"];
        review(snapshot, &src, r, rev, ep, false)?;
        if number(&r["journal_revision"])? <= previous
            || c["context"] != digest("Purity/BrowserFundingFeeCandidate/v1", r)?
            || !contexts.insert(text(&c["context"])?)
        {
            return Err(invalid());
        }
        let record = &c["record"];
        let parameters = record["parameters"].to_string();
        let built = parse(&build_browser_funding_fee(
            src.context,
            src.request,
            src.actor,
            src.at,
            &parameters,
        )?)?;
        let checked = parse(&finalize_browser_funding_fee(
            src.context,
            src.request,
            src.actor,
            src.at,
            &parameters,
            text(&built["unsigned_tx_hex"])?,
            &c["signatures"].to_string(),
        )?)?;
        if checked != *record
            || record["parameters"]["kind"] != r["kind"]
            || number(&record["vsize"])? == 0
            || number(&record["vsize"])? > number(&built["max_vsize"])?
        {
            return Err(invalid());
        }
        quote(&src, r, record, &candidates[..index], false)?;
        previous = number(&r["journal_revision"])?;
    }
    if let Some(cancel) = candidates.iter().find(|c| c["review"]["kind"] == "CANCEL") {
        if snapshot["state"]["recovery_only"] != true
            && !private["recovery_authorizations"].is_array()
            || private["funding_fee_termination"]
                != json!({"format":"purity-browser-funding-fee-termination-v1","candidate_context":cancel["context"],"reason":cancel["review"]["termination"],"terminated_at_utc":cancel["review"]["reviewed_at_utc"]})
        {
            return Err(invalid());
        }
    } else if private.get("funding_fee_termination").is_some() {
        return Err(invalid());
    }
    let attempts = if let Some(a) = private.get("funding_fee_attempts") {
        entries(a, 128, true)?.as_slice()
    } else {
        &[]
    };
    if private.get("funding_fee_attempts").is_none()
        && private.get("funding_fee_deliveries").is_some()
    {
        return Err(invalid());
    }
    let mut attempt_contexts = BTreeMap::new();
    previous = 0;
    for a in attempts {
        fields(a, &["review", "context"])?;
        let r = &a["review"];
        review(snapshot, &src, r, rev, ep, true)?;
        let index = candidates
            .iter()
            .position(|c| c["context"] == r["candidate_context"])
            .ok_or_else(invalid)?;
        let c = &candidates[index];
        let n = number(&r["journal_revision"])?;
        if n <= previous
            || n <= number(&c["review"]["journal_revision"])?
            || candidates.get(index + 1).is_some_and(|next| {
                number(&next["review"]["journal_revision"]).is_ok_and(|v| v <= n)
            })
            || r["kind"] != c["review"]["kind"]
            || r["termination"] != c["review"]["termination"]
            || r["input_locators"] != c["review"]["input_locators"]
            || number(&r["min_fee_increment_sat"])? < number(&c["review"]["min_fee_increment_sat"])?
            || number(&r["max_fee_sat"])? < number(&c["record"]["fee_sat"])?
            || number(&r["max_fee_sat"])? > 2_100_000_000_000_000
            || number(&r["reviewed_at_utc"])? < number(&c["review"]["reviewed_at_utc"])?
            || a["context"] != digest("Purity/BrowserFundingFeeDispatch/v1", r)?
            || attempt_contexts
                .insert(text(&a["context"])?, (r, &c["record"]))
                .is_some()
        {
            return Err(invalid());
        }
        quote(&src, r, &c["record"], &candidates[..index], true)?;
        previous = n;
    }
    let deliveries = if let Some(d) = private.get("funding_fee_deliveries") {
        entries(d, attempts.len(), false)?.as_slice()
    } else {
        &[]
    };
    let mut seen = BTreeSet::new();
    for d in deliveries {
        fields(d, &["attempt_context", "observed_at_utc", "result"])?;
        let (r, record) = attempt_contexts
            .get(text(&d["attempt_context"])?)
            .ok_or_else(invalid)?;
        let result = &d["result"];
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
            || result["txid"] != record["txid"]
            || number(&d["observed_at_utc"])? < number(&r["reviewed_at_utc"])?
            || !seen.insert(text(&d["attempt_context"])?)
            || state == "rejected"
                && !result["code"]
                    .as_i64()
                    .is_some_and(|n| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&n))
        {
            return Err(invalid());
        }
    }
    let summary = json!({"format":"purity-browser-native-funding-fee-history-v1","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":src.actor,"role":snapshot["state"]["role"],"leg":src.frozen["leg"],"journal_revision":revision,"writer_epoch":epoch,"candidate_count":candidates.len().to_string(),"attempt_count":attempts.len().to_string(),"delivery_count":deliveries.len().to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserFundingFeeHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
