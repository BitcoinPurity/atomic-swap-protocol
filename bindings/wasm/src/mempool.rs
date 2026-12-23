use crate::{
    chain::electrum_path,
    electrum::IndexedOutpoint,
    funding::validate_frozen_browser_funding,
    swap::integer,
    transactions::{decode, transaction, verify_browser_spender, Context},
};
use bitcoin::{Amount, OutPoint, TxOut};
use purity_chain_backends::ObservationSource;
use purity_swap::ValidatedLeg;
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser mempool preimage observation")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Output {
    amount_sat: String,
    script_pubkey: String,
    confirmations: String,
    coinbase: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Spender {
    txid: String,
    wtxid: String,
    raw_hex: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hint {
    source: String,
    txid: String,
    vout: String,
    tip_hash: String,
    tip_height: String,
    tip_mtp: String,
    tip_chainwork: String,
    node_version: String,
    mempool_sequence: String,
    rbf: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    chain_utxo: Option<Output>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    mempool_utxo: Option<Output>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    spend: Option<Spender>,
    funds_authorized: bool,
    broadcast_authorized: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumHint {
    source: String,
    profile_json: String,
    evidence: Value,
    max_age: String,
    outpoint: IndexedOutpoint,
}

fn local(raw: &str) -> Result<Value, JsValue> {
    purity_wire::parse_local_strict(raw.as_bytes()).map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn validate_browser_mempool_transaction_response(
    profile_json: &str,
    raw: &str,
    expected_txid: &str,
) -> Result<String, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Envelope {
        version: String,
        network: String,
        profile: String,
        result: Value,
    }
    let profile = purity_chain_backends::RegtestRuntimeProfile::parse(profile_json.as_bytes())
        .map_err(|_| invalid())?;
    let envelope: Envelope = serde_json::from_value(local(raw)?).map_err(|_| invalid())?;
    let result = &envelope.result;
    let tx_hex = result["hex"].as_str().ok_or_else(invalid)?;
    if envelope.version != "experimental-1"
        || envelope.network != "regtest"
        || envelope.profile != profile.id()
        || result.as_object().is_none_or(|r| r.len() != 3)
        || tx_hex.len() > 800_000
    {
        return Err(invalid());
    }
    let txid = result["txid"].as_str().ok_or_else(invalid)?;
    if txid != expected_txid {
        return Err(invalid());
    }
    let mut result =
        mempool_transaction(tx_hex, txid, result["hash"].as_str().ok_or_else(invalid)?)?;
    result["source"] = json!("decoded_core_mempool_transaction_hint");
    Ok(
        json!({"version":envelope.version,"network":envelope.network,"profile":envelope.profile,
        "result":result})
        .to_string(),
    )
}

#[wasm_bindgen]
pub fn decode_electrum_mempool_transaction(
    tx_hex: &str,
    txid: &str,
    wtxid: &str,
) -> Result<String, JsValue> {
    let mut result = mempool_transaction(tx_hex, txid, wtxid)?;
    result["source"] = json!("decoded_electrum_mempool_transaction");
    Ok(result.to_string())
}

fn mempool_transaction(tx_hex: &str, txid: &str, wtxid: &str) -> Result<Value, JsValue> {
    if tx_hex.len() > 800_000 {
        return Err(invalid());
    }
    let tx = transaction(tx_hex)?;
    let inputs: std::collections::BTreeSet<_> =
        tx.input.iter().map(|input| input.previous_output).collect();
    if tx.input.is_empty()
        || tx.output.is_empty()
        || inputs.len() != tx.input.len()
        || inputs.contains(&OutPoint::null())
        || hex::encode(bitcoin::consensus::serialize(&tx)) != tx_hex
        || tx.compute_txid().to_string() != txid
        || tx.compute_wtxid().to_string() != wtxid
    {
        return Err(invalid());
    }
    crate::chain::bounded_output_total(&tx)?;
    let inputs: Vec<_> = tx
        .input
        .iter()
        .map(|i| {
            json!({
                "txid":i.previous_output.txid.to_string(),"vout":i.previous_output.vout.to_string()
            })
        })
        .collect();
    let outputs: Vec<_> = tx
        .output
        .iter()
        .enumerate()
        .map(|(vout, o)| {
            json!({
                "vout":vout.to_string(),"amount_sat":o.value.to_sat().to_string(),
                "script_pubkey":hex::encode(o.script_pubkey.as_bytes())
            })
        })
        .collect();
    Ok(
        json!({"txid":txid,"wtxid":wtxid,"raw_hex":tx_hex,"inputs":inputs,"outputs":outputs,
        "consensus_validated":false,"funds_authorized":false,"broadcast_authorized":false,
        "secret_exposure_authorized":false}),
    )
}

#[wasm_bindgen]
pub fn validate_browser_mempool_response(raw: &str) -> Result<String, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Envelope {
        version: String,
        network: String,
        profile: String,
        result: Value,
    }
    let value = local(raw)?;
    let envelope: Envelope = serde_json::from_value(value.clone()).map_err(|_| invalid())?;
    if envelope.version != "experimental-1"
        || envelope.network != "regtest"
        || envelope.profile.len() != 64
        || !envelope
            .profile
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    if envelope.result["format"] == "regtest-electrum-outpoint-v1" {
        serde_json::from_value::<IndexedOutpoint>(envelope.result).map_err(|_| invalid())?;
    } else {
        let hint: Hint = serde_json::from_value(envelope.result).map_err(|_| invalid())?;
        if hint.source != "core_outpoint_hint" {
            return Err(invalid());
        }
    }
    Ok(value.to_string())
}

#[wasm_bindgen]
pub fn validate_browser_mempool_snapshot_response(raw: &str) -> Result<String, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Snapshot {
        source: String,
        tip_hash: String,
        tip_height: String,
        tip_mtp: String,
        tip_chainwork: String,
        node_version: String,
        mempool_sequence: String,
        rbf: String,
        txids: Vec<String>,
        funds_authorized: bool,
        broadcast_authorized: bool,
        secret_exposure_authorized: bool,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Envelope {
        version: String,
        network: String,
        profile: String,
        result: Snapshot,
    }
    let value = local(raw)?;
    let envelope: Envelope = serde_json::from_value(value.clone()).map_err(|_| invalid())?;
    let hint = &envelope.result;
    let hex = |v: &str| {
        v.len() == 64
            && v.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    let version = integer(&hint.node_version)?;
    if envelope.version != "experimental-1"
        || envelope.network != "regtest"
        || !hex(&envelope.profile)
        || hint.source != "core_mempool_snapshot_hint"
        || !hex(&hint.tip_hash)
        || !hex(&hint.tip_chainwork)
        || hint.tip_chainwork.bytes().all(|b| b == b'0')
        || integer(&hint.tip_mtp)? > u64::from(u32::MAX)
        || version == 0
        || version > u64::from(u32::MAX)
        || integer(&hint.mempool_sequence)? == 0
        || !matches!(hint.rbf.as_str(), "always" | "unknown")
        || hint.txids.len() > 10_000
        || hint.txids.iter().any(|v| !hex(v))
        || hint.txids.windows(2).any(|w| w[0] >= w[1])
        || hint.funds_authorized
        || hint.broadcast_authorized
        || hint.secret_exposure_authorized
    {
        return Err(invalid());
    }
    integer(&hint.tip_height)?;
    Ok(value.to_string())
}

fn core_preimage_hint(
    hint: &Value,
    frozen: &Value,
    leg: &ValidatedLeg,
) -> Result<Option<Spender>, JsValue> {
    let hint: Hint = serde_json::from_value(hint.clone()).map_err(|_| invalid())?;
    let version = integer(&hint.node_version)?;
    let height = integer(&hint.tip_height)?;
    integer(&hint.tip_mtp)?;
    if hint.source != "core_outpoint_hint"
        || hint.txid != frozen["txid"]
        || hint.vout != "0"
        || hint.funds_authorized
        || hint.broadcast_authorized
        || version == 0
        || version > u32::MAX as u64
        || integer(&hint.mempool_sequence)? == 0
        || !["always", "unknown"].contains(&hint.rbf.as_str())
    {
        return Err(invalid());
    }
    for hash in [&hint.tip_hash, &hint.tip_chainwork] {
        if hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid());
        }
    }
    for (output, confirmed) in [(&hint.chain_utxo, true), (&hint.mempool_utxo, false)] {
        if let Some(output) = output {
            let depth = integer(&output.confirmations)?;
            if integer(&output.amount_sat)? != leg.amount
                || output.script_pubkey != hex::encode(leg.htlc.script_pubkey().as_bytes())
                || output.coinbase
                || (confirmed && depth == 0)
                || depth > height.checked_add(1).ok_or_else(invalid)?
            {
                return Err(invalid());
            }
        }
    }
    if let (Some(a), Some(b)) = (&hint.chain_utxo, &hint.mempool_utxo) {
        if a.confirmations != b.confirmations {
            return Err(invalid());
        }
    }
    if hint.spend.is_some() && hint.mempool_utxo.is_some() {
        return Err(invalid());
    }
    Ok(hint.spend)
}

#[wasm_bindgen]
pub fn observe_browser_mempool_preimage(
    context_json: &str,
    frozen_request: &str,
    local_author: &str,
    frozen_at: &str,
    hint_json: &str,
    observed_at: &str,
) -> Result<String, JsValue> {
    if integer(observed_at)? < integer(frozen_at)? {
        return Err(invalid());
    }
    let frozen: Value = decode(&validate_frozen_browser_funding(
        context_json,
        frozen_request,
        local_author,
        frozen_at,
    )?)?;
    let mut context: Context = decode(context_json)?;
    context.now_utc = frozen_at.into();
    let agreement = context.agreement()?;
    let terms = agreement.validated();
    let leg = if frozen["leg"] == "first" {
        terms.first()
    } else {
        terms.second()
    };
    let hint_value = local(hint_json)?;
    let funding_txid = frozen["txid"].as_str().ok_or_else(invalid)?;
    let spend = if hint_value["source"] == "electrum_outpoint_mempool_hint" {
        let hint: ElectrumHint =
            serde_json::from_value(hint_value.clone()).map_err(|_| invalid())?;
        if hint.evidence.get("electrum").is_none_or(Value::is_null) {
            return Err(invalid());
        }
        let (_, path) = electrum_path(
            &hint.profile_json,
            &hint.evidence.to_string(),
            observed_at,
            &hint.max_age,
        )?;
        if path.tip_observation().source != ObservationSource::Electrum
            || path.tip_observation().profile != leg.chain_profile
            || hint.source != "electrum_outpoint_mempool_hint"
        {
            return Err(invalid());
        }
        let exact = transaction(frozen["signed_tx_hex"].as_str().ok_or_else(invalid)?)?;
        let output = TxOut {
            value: Amount::from_sat(leg.amount),
            script_pubkey: leg.htlc.script_pubkey(),
        };
        hint.outpoint
            .mempool_spender(&path, &exact, &output)?
            .map(|(txid, wtxid, raw_hex)| Spender {
                txid: txid.to_string(),
                wtxid: wtxid.to_string(),
                raw_hex,
            })
    } else {
        core_preimage_hint(&hint_value, &frozen, leg)?
    };
    let Some(spend) = spend else {
        return Ok("null".into());
    };
    verify_browser_spender(&spend.raw_hex, &spend.txid, &spend.wtxid, funding_txid, "0")?;
    let tx = transaction(&spend.raw_hex)?;
    let prevout = OutPoint::new(funding_txid.parse().map_err(|_| invalid())?, 0);
    let Ok(secret) = leg.htlc.public_preimage(&tx, prevout) else {
        return Ok("null".into());
    };
    Ok(
        json!({"format":"purity-browser-mempool-preimage-v1","trade_id":terms.trade_id(),
        "agreement_id":terms.agreement_id(),"accept_event_id":agreement.accept_event_id(),
        "local_author_pubkey":local_author,"leg":frozen["leg"],"chain_profile":leg.chain_profile,
        "funding_txid":frozen["txid"],"funding_wtxid":frozen["wtxid"],"funding_vout":"0",
        "secret_hash":terms.terms()["secret_hash"],"secret_hex":hex::encode(secret),
        "spending_txid":spend.txid,"spending_wtxid":spend.wtxid,"node_hint":hint_value,
        "observed_at_utc":observed_at,"mempool_admission":"unverified_node_hint",
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false})
        .to_string(),
    )
}

#[wasm_bindgen]
pub fn validate_browser_mempool_preimage(
    context_json: &str,
    frozen_request: &str,
    local_author: &str,
    frozen_at: &str,
    record_json: &str,
) -> Result<String, JsValue> {
    let record = local(record_json)?;
    let expected = observe_browser_mempool_preimage(
        context_json,
        frozen_request,
        local_author,
        frozen_at,
        &record["node_hint"].to_string(),
        record["observed_at_utc"].as_str().ok_or_else(invalid)?,
    )?;
    if expected == "null" || record != local(&expected)? {
        return Err(invalid());
    }
    Ok(expected)
}
