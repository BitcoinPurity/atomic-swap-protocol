use crate::{
    chain::BrowserOutpointScan,
    funding::validate_frozen_browser_funding,
    risk::assess_swap_reveal,
    swap::integer,
    transactions::{build_swap_spend, decode, transaction, verify_swap_spend_signature, Context},
};
use bitcoin::{
    consensus::serialize,
    hashes::{sha256, Hash},
    Amount, OutPoint, TxOut, Witness,
};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid secret-free browser reveal plan")
}

fn reveal_sizes(
    context_json: &str,
    risk: &Value,
    template: &Value,
) -> Result<(usize, usize), JsValue> {
    let context: Context = decode(context_json)?;
    let agreement = context.agreement()?;
    let mut sizing = transaction(template["unsigned_tx_hex"].as_str().ok_or_else(invalid)?)?;
    // Size locally; never expose a witness or send a dummy redeem to a chain service.
    sizing.input[0].witness = Witness::from_slice(&[
        vec![0; 73],
        vec![0; 32],
        vec![1],
        agreement
            .validated()
            .second()
            .htlc
            .script()
            .as_bytes()
            .to_vec(),
    ]);
    let first_request = json!({"leg":"first","branch":"redeem","funding_txid":risk["first"]["funding_txid"],
        "funding_vout":risk["first"]["funding_vout"],"fee_sat":risk["first"]["declared_fee_budget"],
        "local_fee_cap":agreement.validated().first().fee_cap.to_string(),"local_min_net_amount":agreement.validated().first().min_net_amount.to_string()});
    let first_template: Value =
        decode(&build_swap_spend(context_json, &first_request.to_string())?)?;
    let mut first_sizing = transaction(
        first_template["unsigned_tx_hex"]
            .as_str()
            .ok_or_else(invalid)?,
    )?;
    first_sizing.input[0].witness = Witness::from_slice(&[
        vec![0; 73],
        vec![0; 32],
        vec![1],
        agreement
            .validated()
            .first()
            .htlc
            .script()
            .as_bytes()
            .to_vec(),
    ]);
    Ok((sizing.vsize(), first_sizing.vsize()))
}

#[wasm_bindgen]
pub struct BrowserRevealPlan {
    context_json: String,
    plan: Value,
}

#[cfg(test)]
std::thread_local! {
    static EXPOSURE_CHECKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static FINISH_CHECK_TIMES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[wasm_bindgen]
impl BrowserRevealPlan {
    #[wasm_bindgen(constructor)]
    pub fn new(
        context_json: &str,
        local_author_pubkey: &str,
        risk_request_json: &str,
        spend_request_json: &str,
        first_scan: &BrowserOutpointScan,
        second_scan: &BrowserOutpointScan,
    ) -> Result<BrowserRevealPlan, JsValue> {
        let context: Context = decode(context_json)?;
        let agreement = context.agreement()?;
        let terms = agreement.validated().terms();
        let initiator = if terms["initiator_party"] == "maker" {
            &terms["maker_pubkey"]
        } else {
            &terms["taker_pubkey"]
        };
        if initiator != local_author_pubkey {
            return Err(invalid());
        }
        let risk: Value = serde_json::from_str(&assess_swap_reveal(
            context_json,
            risk_request_json,
            first_scan,
            second_scan,
        )?)
        .map_err(|_| invalid())?;
        let template: Value =
            serde_json::from_str(&build_swap_spend(context_json, spend_request_json)?)
                .map_err(|_| invalid())?;
        let spend: Value = decode(spend_request_json)?;
        if spend["leg"] != "second"
            || spend["branch"] != "redeem"
            || spend["funding_txid"] != risk["second"]["funding_txid"]
            || spend["funding_vout"] != risk["second"]["funding_vout"]
            || purity_wire::uint(&spend["fee_sat"]).map_err(|_| invalid())?
                > purity_wire::uint(&risk["second"]["declared_fee_budget"])
                    .map_err(|_| invalid())?
        {
            return Err(invalid());
        }
        let (max_vsize, first_max_vsize) = reveal_sizes(context_json, &risk, &template)?;
        Ok(Self {
            context_json: context_json.into(),
            plan: json!({"format":"purity-browser-reveal-plan-v1",
                "local_author_pubkey":local_author_pubkey,"risk":risk,
                "signed_context_json":context_json,
                "risk_request_json":risk_request_json,"spend_request_json":spend_request_json,
                "template":template,"max_vsize":max_vsize.to_string(),"first_max_vsize":first_max_vsize.to_string(),
                "prepared_at_utc":context.now_utc,"funds_authorized":false,
                "broadcast_authorized":false,"secret_exposure_authorized":false}),
        })
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        #[cfg(test)]
        FINISH_CHECK_TIMES.with_borrow_mut(|times| times.push(now_utc.into()));
        let now = integer(now_utc)?;
        for lower in [
            &self.plan["prepared_at_utc"],
            &self.plan["risk"]["utc_lower"],
        ] {
            if now < purity_wire::uint(lower).map_err(|_| invalid())? {
                return Err(invalid());
            }
        }
        for upper in [
            &self.plan["risk"]["utc_upper"],
            &self.plan["risk"]["expires_at_utc"],
        ] {
            if now > purity_wire::uint(upper).map_err(|_| invalid())? {
                return Err(invalid());
            }
        }
        Ok(self.plan.to_string())
    }

    pub fn verify_signature(&self, signature_hex: &str, now_utc: &str) -> Result<String, JsValue> {
        self.finish(now_utc)?;
        let spend = self.plan["spend_request_json"]
            .as_str()
            .ok_or_else(invalid)?;
        let unsigned = self.plan["template"]["unsigned_tx_hex"]
            .as_str()
            .ok_or_else(invalid)?;
        let verified: Value = serde_json::from_str(&verify_swap_spend_signature(
            &self.context_json,
            spend,
            unsigned,
            signature_hex,
        )?)
        .map_err(|_| invalid())?;
        let context: Context = decode(&self.context_json)?;
        let agreement = context.agreement()?;
        let mut sizing = transaction(unsigned)?;
        sizing.input[0].witness = Witness::from_slice(&[
            hex::decode(signature_hex).map_err(|_| invalid())?,
            vec![0; 32],
            vec![1],
            agreement
                .validated()
                .second()
                .htlc
                .script()
                .as_bytes()
                .to_vec(),
        ]);
        let mut result = self.plan.clone();
        result["format"] = json!("purity-browser-reveal-signature-v1");
        result["signature_hex"] = verified["signature_hex"].clone();
        result["fee_sat"] = verified["fee_sat"].clone();
        result["vsize"] = json!(sizing.vsize().to_string());
        result["signature_checked_at_utc"] = json!(now_utc);
        Ok(result.to_string())
    }

    pub(super) fn exposure_record(
        &self,
        frozen_request: &str,
        frozen_at: &str,
        signature: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        #[cfg(test)]
        EXPOSURE_CHECKS.set(EXPOSURE_CHECKS.get() + 1);
        let signed: Value = decode(&self.verify_signature(signature, now)?)?;
        let actor = self.plan["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?;
        let mut frozen_context: Value = decode(&self.context_json)?;
        frozen_context["now_utc"] = json!(frozen_at);
        let frozen: Value = decode(&validate_frozen_browser_funding(
            &frozen_context.to_string(),
            frozen_request,
            actor,
            frozen_at,
        )?)?;
        let funding: Value = decode(frozen_request)?;
        let risk_request: Value = decode(
            self.plan["risk_request_json"]
                .as_str()
                .ok_or_else(invalid)?,
        )?;
        let first = &self.plan["risk"]["first"];
        if frozen["leg"] != "first"
            || frozen["txid"] != first["funding_txid"]
            || first["funding_vout"] != "0"
            || frozen["chain_profile"] != first["chain_profile"]
            || frozen["trade_id"] != self.plan["risk"]["trade_id"]
            || frozen["agreement_id"] != self.plan["risk"]["agreement_id"]
            || integer(now)? < integer(frozen_at)?
            || risk_request["first_notice"]["payload"]["ready_events"]
                != json!([
                    funding["funding"]["initiator_ready"],
                    funding["funding"]["participant_ready"]
                ])
        {
            return Err(invalid());
        }
        Ok(json!({"format":"purity-browser-secret-exposure-v1", "frozen_request_json":frozen_request,
            "frozen_at_utc":frozen_at,"frozen_first_txid":frozen["txid"],"signature_record":signed,
            "marked_at_utc":now,"funds_authorized":false,"broadcast_authorized":false,
            "secret_exposure_authorized":false}).to_string())
    }

    pub(super) fn actor(&self) -> Result<&str, JsValue> {
        self.plan["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)
    }

    pub(super) fn agreement_id(&self) -> Result<&str, JsValue> {
        self.plan["risk"]["agreement_id"]
            .as_str()
            .ok_or_else(invalid)
    }

    pub fn assemble_exposed(
        &self,
        signature: &str,
        secret_hex: &str,
        marker_json: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        self.finish(now)?;
        let marker: Exposure = decode(marker_json)?;
        let expected: Value = decode(&self.exposure_record(
            &marker.frozen_request_json,
            &marker.frozen_at_utc,
            signature,
            &marker.marked_at_utc,
        )?)?;
        let supplied: Value = decode(marker_json)?;
        if expected != supplied {
            return Err(invalid());
        }
        self.assemble_verified(&expected, secret_hex, now)
    }
}

impl BrowserRevealPlan {
    fn assemble_verified(
        &self,
        expected: &Value,
        secret_hex: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        self.finish(now)?;
        if integer(now)? < integer(expected["marked_at_utc"].as_str().ok_or_else(invalid)?)?
            || secret_hex.len() != 64
            || !secret_hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid());
        }
        let secret = Zeroizing::new(hex::decode(secret_hex).map_err(|_| invalid())?);
        let context: Context = decode(&self.context_json)?;
        let agreement = context.agreement()?;
        let leg = agreement.validated().second();
        if sha256::Hash::hash(&secret).to_string() != agreement.validated().terms()["secret_hash"] {
            return Err(invalid());
        }
        let signed = &expected["signature_record"];
        let mut tx = transaction(
            signed["template"]["unsigned_tx_hex"]
                .as_str()
                .ok_or_else(invalid)?,
        )?;
        tx.input[0].witness = Witness::from_slice(&[
            hex::decode(signed["signature_hex"].as_str().ok_or_else(invalid)?)
                .map_err(|_| invalid())?,
            secret.to_vec(),
            vec![1],
            leg.htlc.script().as_bytes().to_vec(),
        ]);
        let prevout = OutPoint::new(
            tx.input[0].previous_output.txid,
            tx.input[0].previous_output.vout,
        );
        leg.htlc
            .verify_signed_spend(
                &tx,
                prevout,
                &TxOut {
                    value: Amount::from_sat(leg.amount),
                    script_pubkey: leg.htlc.script_pubkey(),
                },
                false,
            )
            .map_err(|_| invalid())?;
        Ok(json!({"format":"purity-browser-first-redeem-v1","exposure_id":purity_wire::digest("Purity/BrowserSecretExposure/v1",expected).map_err(|_| invalid())?,
            "signed_tx_hex":hex::encode(serialize(&tx)),"txid":tx.compute_txid().to_string(),"wtxid":tx.compute_wtxid().to_string(),
            "fee_sat":signed["fee_sat"],"vsize":tx.vsize().to_string(),"assembled_at_utc":now,
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false}).to_string())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Exposure {
    format: String,
    frozen_request_json: String,
    frozen_at_utc: String,
    frozen_first_txid: String,
    signature_record: Value,
    marked_at_utc: String,
    funds_authorized: bool,
    broadcast_authorized: bool,
    secret_exposure_authorized: bool,
}

pub(super) struct VerifiedExposure {
    plan: BrowserRevealPlan,
    marker: Value,
}

impl VerifiedExposure {
    pub(super) fn normalized(&self) -> &Value {
        &self.marker
    }

    pub(super) fn validate_initial_signature(&self, signature: &Value) -> Result<(), JsValue> {
        let now = signature["signature_checked_at_utc"]
            .as_str()
            .ok_or_else(invalid)?;
        let mut expected = self.marker["signature_record"].clone();
        expected["signature_checked_at_utc"] = json!(now);
        if expected != *signature
            || integer(now)? < integer(self.marker["frozen_at_utc"].as_str().ok_or_else(invalid)?)?
        {
            return Err(invalid());
        }
        self.plan.finish(now)?;
        Ok(())
    }

    pub(super) fn validate_redeem(&self, redeem_json: &str) -> Result<String, JsValue> {
        let redeem: Value = decode(redeem_json)?;
        let tx = transaction(redeem["signed_tx_hex"].as_str().ok_or_else(invalid)?)?;
        let secret = tx
            .input
            .first()
            .and_then(|input| input.witness.iter().nth(1))
            .ok_or_else(invalid)?;
        let expected: Value = decode(&self.plan.assemble_verified(
            &self.marker,
            &hex::encode(secret),
            redeem["assembled_at_utc"].as_str().ok_or_else(invalid)?,
        )?)?;
        if expected != redeem {
            return Err(invalid());
        }
        Ok(redeem.to_string())
    }
}

pub(super) fn historical_plan(
    context: &str,
    request: &str,
    actor: &str,
    frozen_at: &str,
    marker_json: &str,
) -> Result<VerifiedExposure, JsValue> {
    let marker: Exposure = decode(marker_json)?;
    let signed = &marker.signature_record;
    let keys = signed
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .map(String::as_str)
        .collect::<Vec<_>>();
    let mut expected_keys = vec![
        "format",
        "local_author_pubkey",
        "risk",
        "signed_context_json",
        "risk_request_json",
        "spend_request_json",
        "template",
        "max_vsize",
        "first_max_vsize",
        "prepared_at_utc",
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
        "signature_hex",
        "fee_sat",
        "vsize",
        "signature_checked_at_utc",
    ];
    expected_keys.sort_unstable();
    if keys != expected_keys
        || marker.format != "purity-browser-secret-exposure-v1"
        || marker.frozen_request_json != request
        || marker.frozen_at_utc != frozen_at
        || marker.funds_authorized
        || marker.broadcast_authorized
        || marker.secret_exposure_authorized
        || signed["format"] != "purity-browser-reveal-signature-v1"
        || signed["signed_context_json"] != context
        || signed["local_author_pubkey"] != actor
        || signed["signature_checked_at_utc"] != marker.marked_at_utc
        || signed["risk"]["first"]["funding_txid"] != marker.frozen_first_txid
        || signed["funds_authorized"] != false
        || signed["broadcast_authorized"] != false
        || signed["secret_exposure_authorized"] != false
    {
        return Err(invalid());
    }
    crate::risk::historical_risk(
        context,
        signed["risk_request_json"].as_str().ok_or_else(invalid)?,
        &signed["risk"],
    )?;
    let spend: Value = decode(signed["spend_request_json"].as_str().ok_or_else(invalid)?)?;
    if spend["leg"] != "second"
        || spend["branch"] != "redeem"
        || spend["funding_txid"] != signed["risk"]["second"]["funding_txid"]
        || spend["funding_vout"] != signed["risk"]["second"]["funding_vout"]
        || purity_wire::uint(&spend["fee_sat"]).map_err(|_| invalid())?
            > purity_wire::uint(&signed["risk"]["second"]["declared_fee_budget"])
                .map_err(|_| invalid())?
    {
        return Err(invalid());
    }
    let built: Value = decode(&build_swap_spend(
        context,
        signed["spend_request_json"].as_str().ok_or_else(invalid)?,
    )?)?;
    let decoded_context: Context = decode(context)?;
    let (max_vsize, first_max_vsize) = reveal_sizes(context, &signed["risk"], &built)?;
    if built != signed["template"]
        || purity_wire::uint(&signed["max_vsize"]).map_err(|_| invalid())? != max_vsize as u64
        || purity_wire::uint(&signed["first_max_vsize"]).map_err(|_| invalid())?
            != first_max_vsize as u64
        || signed["prepared_at_utc"] != decoded_context.now_utc
    {
        return Err(invalid());
    }
    // Restored evidence is historical only; never reuse it as a current scan or exposure grant.
    let mut plan = signed.clone();
    let object = plan.as_object_mut().ok_or_else(invalid)?;
    for field in [
        "signature_hex",
        "fee_sat",
        "vsize",
        "signature_checked_at_utc",
    ] {
        object.remove(field).ok_or_else(invalid)?;
    }
    plan["format"] = json!("purity-browser-reveal-plan-v1");
    let result = BrowserRevealPlan {
        context_json: context.into(),
        plan,
    };
    let rebuilt: Value = decode(&result.exposure_record(
        request,
        frozen_at,
        signed["signature_hex"].as_str().ok_or_else(invalid)?,
        &marker.marked_at_utc,
    )?)?;
    if rebuilt != decode::<Value>(marker_json)? {
        return Err(invalid());
    }
    Ok(VerifiedExposure {
        plan: result,
        marker: rebuilt,
    })
}

#[wasm_bindgen]
pub fn validate_browser_reveal_exposure(
    context: &str,
    request: &str,
    actor: &str,
    frozen_at: &str,
    marker_json: &str,
) -> Result<String, JsValue> {
    Ok(
        historical_plan(context, request, actor, frozen_at, marker_json)?
            .normalized()
            .to_string(),
    )
}

#[wasm_bindgen]
pub fn validate_browser_first_redeem(
    context: &str,
    request: &str,
    actor: &str,
    frozen_at: &str,
    marker_json: &str,
    redeem_json: &str,
) -> Result<String, JsValue> {
    historical_plan(context, request, actor, frozen_at, marker_json)?.validate_redeem(redeem_json)
}

#[cfg(test)]
mod exposure_reuse_tests {
    use super::*;

    fn cases() -> Vec<Value> {
        serde_json::from_str::<Value>(include_str!(
            "../../../test-vectors/historical-exposures.json"
        ))
        .unwrap()["cases"]
            .as_array()
            .unwrap()
            .clone()
    }

    fn record(case: &Value, snapshot: &Value) -> Value {
        let marker = &snapshot["private_material"]["first_reveal_exposure"]["record"];
        let signed = &marker["signature_record"];
        let context: Context = decode(signed["signed_context_json"].as_str().unwrap()).unwrap();
        let agreement = context.agreement().unwrap();
        let mut tx = transaction(signed["template"]["unsigned_tx_hex"].as_str().unwrap()).unwrap();
        tx.input[0].witness = Witness::from_slice(&[
            hex::decode(signed["signature_hex"].as_str().unwrap()).unwrap(),
            vec![7; 32],
            vec![1],
            agreement
                .validated()
                .second()
                .htlc
                .script()
                .as_bytes()
                .to_vec(),
        ]);
        let record = json!({"format":"purity-browser-first-redeem-v1",
            "exposure_id":purity_wire::digest("Purity/BrowserSecretExposure/v1",marker).unwrap(),
            "signed_tx_hex":hex::encode(serialize(&tx)),"txid":tx.compute_txid().to_string(),
            "wtxid":tx.compute_wtxid().to_string(),"fee_sat":signed["fee_sat"],
            "vsize":tx.vsize().to_string(),"assembled_at_utc":case["assembled_at_utc"],
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false});
        assert_eq!(
            sha256::Hash::hash(record.to_string().as_bytes()).to_string(),
            case["redeem_sha256"].as_str().unwrap()
        );
        record
    }

    #[test]
    fn standalone_redeem_checks_exposure_once_per_independent_call() {
        for case in cases() {
            let snapshot: Value = decode_archive(case["marker_snapshot_json"].as_str().unwrap());
            let envelope = &snapshot["private_material"]["first_reveal_exposure"];
            let marker = &envelope["record"];
            let redeem = record(&case, &snapshot);
            EXPOSURE_CHECKS.set(0);
            for expected in 1..=2 {
                let result = validate_browser_first_redeem(
                    envelope["context_json"].as_str().unwrap(),
                    marker["frozen_request_json"].as_str().unwrap(),
                    snapshot["private_material"]["local_author_pubkey"]
                        .as_str()
                        .unwrap(),
                    marker["frozen_at_utc"].as_str().unwrap(),
                    &marker.to_string(),
                    &redeem.to_string(),
                )
                .unwrap();
                assert_eq!(result, redeem.to_string());
                assert_eq!(EXPOSURE_CHECKS.get(), expected, "{}", case["id"]);
            }
        }
    }

    fn decode_archive(raw: &str) -> Value {
        purity_wire::parse_archive_strict(raw.as_bytes()).unwrap()
    }

    #[test]
    fn marker_history_reuses_signature_but_checks_distinct_preparation_time() {
        for case in cases() {
            EXPOSURE_CHECKS.set(0);
            FINISH_CHECK_TIMES.with_borrow_mut(Vec::clear);
            let snapshot = decode_archive(case["marker_snapshot_json"].as_str().unwrap());
            let envelope = &snapshot["private_material"]["first_reveal_exposure"];
            let result = crate::reveal_history::validate_browser_first_reveal_history(
                case["marker_snapshot_json"].as_str().unwrap(),
                case["revision"].as_str().unwrap(),
                case["epoch"].as_str().unwrap(),
            )
            .unwrap();
            assert_eq!(result, case["marker_summary_json"].as_str().unwrap());
            assert_eq!(EXPOSURE_CHECKS.get(), 1, "{}", case["id"]);
            let expected = vec![
                envelope["record"]["marked_at_utc"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
                envelope["preparation"]["signature"]["signature_checked_at_utc"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
            ];
            FINISH_CHECK_TIMES.with_borrow(|times| assert_eq!(times, &expected, "{}", case["id"]));
        }
    }

    #[test]
    fn queued_history_reuses_its_verified_marker_without_skipping_preparation() {
        for case in cases() {
            let mut snapshot = decode_archive(case["marker_snapshot_json"].as_str().unwrap());
            let redeem = record(&case, &snapshot);
            snapshot["private_material"]["queued_first_redeem"] = json!({
                "format":"purity-browser-first-redeem-queue-v1","writer_epoch":case["epoch"],
                "queued_at_utc":case["queued_at_utc"],"record":redeem});
            snapshot["outbox"].as_array_mut().unwrap().push(json!({
                "action_id":format!("redeem:{}",redeem["txid"].as_str().unwrap()),
                "kind":"BROADCAST_REDEEM","payload":{"type":"BROADCAST_REDEEM",
                "txid":redeem["txid"],"raw_hex":redeem["signed_tx_hex"]},"acknowledged":false}));
            EXPOSURE_CHECKS.set(0);
            FINISH_CHECK_TIMES.with_borrow_mut(Vec::clear);
            let result = crate::reveal_history::validate_browser_first_reveal_history(
                &snapshot.to_string(),
                case["revision"].as_str().unwrap(),
                case["epoch"].as_str().unwrap(),
            )
            .unwrap();
            assert_eq!(result, case["queued_summary_json"].as_str().unwrap());
            assert_eq!(EXPOSURE_CHECKS.get(), 1, "{}", case["id"]);
            let envelope = &snapshot["private_material"]["first_reveal_exposure"];
            let expected = vec![
                envelope["record"]["marked_at_utc"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
                envelope["preparation"]["signature"]["signature_checked_at_utc"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
                case["assembled_at_utc"].as_str().unwrap().to_owned(),
            ];
            FINISH_CHECK_TIMES.with_borrow(|times| assert_eq!(times, &expected, "{}", case["id"]));
        }
    }
}
