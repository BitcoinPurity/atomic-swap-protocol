use crate::{recovery_keys::commitment, swap::integer, transactions::Context};
use purity_swap::RecoveryKeyProof;
use purity_wire::{canonical, parse_local_strict, tagged};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser recovery authorization")
}
pub(super) fn fields(value: &Value, keys: &[&str]) -> Result<(), JsValue> {
    let object = value.as_object().ok_or_else(invalid)?;
    if object.len() != keys.len() || keys.iter().any(|k| !object.contains_key(*k)) {
        return Err(invalid());
    }
    Ok(())
}
pub(super) fn number(value: &Value) -> Result<u64, JsValue> {
    integer(value.as_str().ok_or_else(invalid)?)
}
pub(super) fn counter(value: &Value) -> Result<u64, JsValue> {
    let n = number(value)?;
    if n == 0 || n > 1_048_575 {
        return Err(invalid());
    }
    Ok(n)
}
pub(super) fn hash(value: &Value) -> Result<(), JsValue> {
    let s = value.as_str().ok_or_else(invalid)?;
    if s.len() != 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    Ok(())
}
const FALSE_FLAGS: [&str; 4] = [
    "funds_authorized",
    "broadcast_authorized",
    "secret_exposure_authorized",
    "recovery_reactivated",
];
fn no_permission(value: &Value) -> Result<(), JsValue> {
    if FALSE_FLAGS.iter().any(|k| value[k] != false) {
        return Err(invalid());
    }
    Ok(())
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
            for child in items {
                public_only(child)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn validate_review(
    context: &str,
    actor: &str,
    review: &Value,
    origin: &Value,
    at: u64,
    expires: u64,
) -> Result<Value, JsValue> {
    let known = commitment(context, actor)?;
    let signed: Context = crate::transactions::decode(context)?;
    let agreement = signed.agreement()?;
    fields(
        review,
        &[
            "format",
            "trade_id",
            "agreement_id",
            "local_author_pubkey",
            "role",
            "journal_revision",
            "writer_epoch",
            "state_digest",
            "reviewed_at_utc",
            "expires_at_utc",
            "preserved_state",
            "new_trades_allowed",
            "chains",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
        ],
    )?;
    no_permission(review)?;
    hash(&review["state_digest"])?;
    let unfunded = review["format"] == "purity-browser-unfunded-recovery-review-v1";
    if (!unfunded && review["format"] != "purity-browser-recovery-review-v1")
        || review["trade_id"] != known["trade_id"]
        || review["agreement_id"] != known["agreement_id"]
        || review["role"] != known["role"]
        || review["local_author_pubkey"] != actor
        || review["new_trades_allowed"] != false
        || number(&origin["source_revision"])? > counter(&review["journal_revision"])?
        || counter(&origin["source_epoch"])? > counter(&review["writer_epoch"])?
        || number(&review["reviewed_at_utc"])? < at
        || number(&review["reviewed_at_utc"])? > expires
        || number(&review["reviewed_at_utc"])?.checked_add(30)
            != Some(number(&review["expires_at_utc"])?)
    {
        return Err(invalid());
    }
    let state = &review["preserved_state"];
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
    if state["role"] != known["role"]
        || state["recovery_only"] != true
        || [
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
        ]
        .iter()
        .any(|k| !state[k].is_boolean())
        || if unfunded {
            state["funding_released"] != false
                || state["secret_exposure_possible"] != false
                || state["settled"] != false
                || state["ready_sent"] == true && state["watch_installed"] != true
        } else {
            [
                "ready_sent",
                "peer_ready",
                "watch_installed",
                "funding_released",
            ]
            .iter()
            .any(|k| state[k] != true)
        }
        || !state["secret_exposure_possible"].is_boolean()
        || !state["settled"].is_boolean()
        || state["secret_exposure_possible"] == true && known["role"] != "Initiator"
    {
        return Err(invalid());
    }
    fields(&review["chains"], &["first", "second"])?;
    let source = &review["chains"]["first"]["tip"]["source"];
    if source != "electrum" && source != "browser_header_proof" {
        return Err(invalid());
    }
    for leg in ["first", "second"] {
        let chain = &review["chains"][leg];
        fields(
            chain,
            if unfunded {
                &["tip", "script_pubkey", "script", "candidate_scan", "pool"]
            } else {
                &["tip", "contract", "pool_contract", "candidate_scan", "pool"]
            },
        )?;
        let tip = &chain["tip"];
        let profile = &agreement.validated().terms()[leg]["chain_profile"];
        hash(&tip["tip_hash"])?;
        hash(&tip["chainwork"])?;
        if tip["profile"] != *profile
            || tip["network"] != "regtest"
            || tip["funds_authorized"] != false
            || tip["source"] != *source
        {
            return Err(invalid());
        }
        let parts: &[&str] = if unfunded {
            &["script", "candidate_scan"]
        } else {
            &["contract", "pool_contract", "candidate_scan"]
        };
        for part in parts {
            let observation = &chain[*part];
            if *part != "script" {
                no_permission(observation)?;
            }
            if observation["profile"] != *profile
                || observation["tip_hash"] != tip["tip_hash"]
                || observation["tip_height"] != tip["height"]
                || observation["tip_chainwork"] != tip["chainwork"]
            {
                return Err(invalid());
            }
            if *part != "candidate_scan"
                && *part != "script"
                && (observation["trade_id"] != known["trade_id"]
                    || observation["agreement_id"] != known["agreement_id"]
                    || observation["local_author_pubkey"] != actor
                    || observation["leg"] != leg
                    || source == "electrum" && observation["source"] != *source)
            {
                return Err(invalid());
            }
        }
        if unfunded {
            let script = &chain["script"];
            fields(
                script,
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
            let scan = &chain["candidate_scan"];
            let expected_leg = if leg == "first" {
                agreement.validated().first()
            } else {
                agreement.validated().second()
            };
            if chain["script_pubkey"] != hex::encode(expected_leg.htlc.script_pubkey().as_bytes())
                || script["network"] != "regtest"
                || script["source"] != *source
                || script["start_height"] != "1"
                || script["matches"] != json!([])
                || script["mempool_status"] != "unknown"
                || script["utxo_status"] != "unknown"
                || script["funds_authorized"] != false
                || scan["format"] != "purity-browser-recovery-candidates-v1"
                || scan["start_height"] != "1"
                || scan["candidates"] != json!([])
                || scan["tip_mtp"] != tip["mtp"]
                || scan["pool_completeness"] != "caller_must_verify"
                || scan["utxo_status"] != "unknown"
            {
                return Err(invalid());
            }
            number(&scan["pool_transactions_supplied"])?;
        }
        fields(
            &chain["pool"],
            &["node_version", "rbf", "mempool_sequence", "digest"],
        )?;
        if source == "electrum"
            && (!chain["pool"]["node_version"].is_null()
                || !chain["pool"]["mempool_sequence"].is_null()
                || chain["pool"]["rbf"] != "unknown")
        {
            return Err(invalid());
        }
        hash(&chain["pool"]["digest"])?;
    }
    Ok(known)
}

pub(super) fn body_context(
    context: &str,
    actor: &str,
    body: &Value,
) -> Result<(Value, String), JsValue> {
    public_only(body)?;
    fields(
        body,
        &[
            "kind",
            "nonce",
            "review",
            "origin",
            "keys",
            "deadlines_utc",
            "reviewed_at_utc",
            "expires_at_utc",
            "new_trades_allowed",
        ],
    )?;
    let known = commitment(context, actor)?;
    let signed: Context = crate::transactions::decode(context)?;
    let agreement = signed.agreement()?;
    if body["kind"] != "browser-recovery-authorization-v1"
        || body["new_trades_allowed"] != false
        || body["keys"] != known["keys"]
        || body["deadlines_utc"] != agreement.validated().terms()["deadlines"]
    {
        return Err(invalid());
    }
    hash(&body["nonce"])?;
    let at = number(&body["reviewed_at_utc"])?;
    if at.checked_add(30) != Some(number(&body["expires_at_utc"])?) {
        return Err(invalid());
    }
    let origin = &body["origin"];
    fields(
        origin,
        &["format", "source_revision", "source_epoch", "state_digest"],
    )?;
    if origin["format"] != "purity-browser-recovery-origin-v1" {
        return Err(invalid());
    }
    hash(&origin["state_digest"])?;
    validate_review(
        context,
        actor,
        &body["review"],
        origin,
        at,
        number(&body["expires_at_utc"])?,
    )?;
    let digest = hex::encode(tagged(
        "Purity/LocalRecoveryAuthorization/v1",
        &canonical(body).map_err(|_| invalid())?,
    ));
    Ok((known, digest))
}

pub(super) fn validate(context: &str, actor: &str, raw: &str) -> Result<Value, JsValue> {
    let record = parse_local_strict(raw.as_bytes()).map_err(|_| invalid())?;
    fields(&record, &["body", "context", "key_proof"])?;
    public_only(&record)?;
    hash(&record["context"])?;
    let (known, digest) = body_context(context, actor, &record["body"])?;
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
pub fn validate_browser_recovery_authorization(
    context: &str,
    actor: &str,
    record: &str,
    revision: &str,
    epoch: &str,
) -> Result<String, JsValue> {
    let record = validate(context, actor, record)?;
    let rev = counter(&Value::String(revision.into()))?;
    let current_epoch = counter(&Value::String(epoch.into()))?;
    if counter(&record["body"]["review"]["journal_revision"])? >= rev
        || counter(&record["body"]["review"]["writer_epoch"])? > current_epoch
    {
        return Err(invalid());
    }
    let known = commitment(context, actor)?;
    Ok(json!({"format":"purity-browser-recovery-authorization-verified-v1", "context":record["context"],
        "trade_id":known["trade_id"],"agreement_id":known["agreement_id"],"role":known["role"],
        "keys_verified":true,"funds_authorized":false,"broadcast_authorized":false,
        "secret_exposure_authorized":false,"recovery_reactivated":false}).to_string())
}
