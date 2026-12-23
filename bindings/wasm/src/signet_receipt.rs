use crate::network;
use crate::signet_finality::BrowserSignetIsolatedSettlementReview;
use crate::transactions::Context;
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid current Signet receipt proof")
}
fn parse(raw: &str) -> Option<Value> {
    purity_wire::parse_local_strict(raw.as_bytes()).ok()
}
fn number(value: &Value) -> Option<u64> {
    purity_wire::uint(value).ok()
}
pub(super) fn flags(value: &mut Value) {
    for key in [
        "source_authenticated",
        "history_completeness_proved",
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
        "recovery_reactivated",
        "inventory_release_authorized",
        "receipt_authorized",
    ] {
        value[key] = json!(false);
    }
}

pub(super) fn receipt_identity(raw: &Value, agreement: &purity_swap::SignedAgreement) -> Value {
    let terms = agreement.validated();
    let t = terms.terms();
    let (base, quote) = if terms.first().chain_profile == t["context"]["base_chain_profile"] {
        (terms.first().amount, terms.second().amount)
    } else {
        (terms.second().amount, terms.first().amount)
    };
    json!({"receipt_version":"1","trade_id":terms.trade_id(),"order_id":t["order_id"],"agreement_id":terms.agreement_id(),
        "maker_pubkey":t["maker_pubkey"],"taker_pubkey":t["taker_pubkey"],"context":t["context"],"base_amount":base.to_string(),"quote_amount":quote.to_string(),"price":raw["order"]["payload"]["price"]})
}

pub(super) fn proof(
    review: &mut BrowserSignetIsolatedSettlementReview,
    context: &str,
    now: u64,
) -> Option<Value> {
    let current = review.value(now)?;
    let mtps = review.receipt_mtps();
    let raw = parse(context)?;
    let parsed: Context = serde_json::from_value(raw.clone()).ok()?;
    let agreement = parsed.agreement().ok()?;
    let terms = agreement.validated();
    let t = terms.terms();
    let market =
        crate::transactions::signet_market_for_context(&raw["order"]["network_context"]).ok()?;
    if raw["asset_limits"] != market["asset_limits"]
        || raw["order"]["network_context"] != market["network_context"]
        || current["trade_id"] != terms.trade_id()
        || current["agreement_id"] != terms.agreement_id()
        || current["accept_event_id"] != agreement.accept_event_id()
        || current["outcome"] != "redeemed"
        || ![&t["maker_pubkey"], &t["taker_pubkey"]].contains(&&current["local_author_pubkey"])
        || now >= number(&current["expires_at_utc"])?
    {
        return None;
    }
    let mut points = Vec::new();
    for (i, name) in ["first", "second"].into_iter().enumerate() {
        let observation = &current["settlement"][name];
        if observation["spend_semantics"] != "agreed_htlc"
            || observation["spend"]["branch"] != "redeem"
            || observation["spend"]["agreed_payment"] != true
        {
            return None;
        }
        points.push(json!({"funding_txid":observation["funding_txid"],"funding_vout":observation["funding_vout"],
            "redeem_txid":observation["spend_txid"],"block_hash":observation["spend_block_hash"],"block_height":observation["spend_height"],"block_mtp":mtps[i].to_string()}));
    }
    let mut body = receipt_identity(&raw, &agreement);
    body["first"] = points[0].clone();
    body["second"] = points[1].clone();
    body["settled_time_mtp"] = json!(mtps[0].max(mtps[1]).to_string());
    let id = purity_wire::digest("Purity/Receipt/v1", &body).ok()?;
    let mut result = json!({"format":"purity-signet-current-receipt-proof-v1","network":network::name(),"receipt_body":body,"receipt_id":id,
        "network_context":raw["order"]["network_context"],"local_author_pubkey":current["local_author_pubkey"],
        "isolated_settlement_request_id":current["request_id"],"accept_event_id":current["accept_event_id"],
        "first_tip":current["settlement"]["first"]["tip_hash"],"second_tip":current["settlement"]["second"]["tip_hash"],
        "checked_at_utc":now.to_string(),"expires_at_utc":current["expires_at_utc"]});
    flags(&mut result);
    Some(result)
}
fn claims(context: &str, first: &str, second: &str, now: u64) -> Option<[VerifiedEvent; 2]> {
    let source = parse(context)?;
    let context: Context = serde_json::from_value(source.clone()).ok()?;
    context.agreement().ok()?;
    let market =
        crate::transactions::signet_market_for_context(&source["order"]["network_context"]).ok()?;
    if source["asset_limits"] != market["asset_limits"]
        || source["order"]["network_context"] != market["network_context"]
    {
        return None;
    }
    let at = ["order", "take", "accept"]
        .into_iter()
        .map(|key| number(&source[key]["created_at"]))
        .collect::<Option<Vec<_>>>()?
        .into_iter()
        .max()?;
    if now < at {
        return None;
    }
    let original = ["order", "take", "accept"]
        .into_iter()
        .map(|key| {
            purity_wire::verify(
                source[key].to_string().as_bytes(),
                VerifyTime {
                    now: at,
                    future_tolerance: 0,
                },
            )
            .ok()
        })
        .collect::<Option<Vec<_>>>()?;
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let first = purity_wire::verify(first.as_bytes(), time).ok()?;
    let second = purity_wire::verify(second.as_bytes(), time).ok()?;
    purity_order_protocol::validate_receipt_pair(
        &original[0],
        &original[1],
        &original[2],
        &first,
        &second,
    )
    .ok()?;
    Some([first, second])
}
fn authors(value: &mut Value, first: &VerifiedEvent, second: &VerifiedEvent) {
    for (name, key) in [
        ("maker_event_id", "maker_pubkey"),
        ("taker_event_id", "taker_pubkey"),
    ] {
        value[name] = json!(if first.author() == value["receipt_body"][key] {
            first.id()
        } else {
            second.id()
        });
    }
}
#[wasm_bindgen]
pub fn validate_signet_receipt_pair_claim(
    context: &str,
    first: &str,
    second: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = number(&json!(now_utc)).ok_or_else(invalid)?;
    let [first, second] = claims(context, first, second, now).ok_or_else(invalid)?;
    let mut value = json!({"format":"purity-signet-receipt-pair-claim-v1","network":network::name(),"receipt_id":first.value()["payload"]["receipt_id"],
        "receipt_body":first.value()["payload"]["receipt_body"],"settlement_verified":false});
    authors(&mut value, &first, &second);
    flags(&mut value);
    Ok(value.to_string())
}
#[wasm_bindgen]
impl BrowserSignetIsolatedSettlementReview {
    pub fn prepare_receipt_body(
        &mut self,
        context: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        Ok(
            proof(self, context, number(&json!(now_utc)).ok_or_else(invalid)?)
                .ok_or_else(invalid)?
                .to_string(),
        )
    }
    pub fn verify_receipt_pair(
        &mut self,
        context: &str,
        first: &str,
        second: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        let now = number(&json!(now_utc)).ok_or_else(invalid)?;
        let value = verified_pair(self, context, first, second, now).ok_or_else(invalid)?;
        Ok(value.to_string())
    }
}
fn verified_pair(
    review: &mut BrowserSignetIsolatedSettlementReview,
    context: &str,
    first: &str,
    second: &str,
    now: u64,
) -> Option<Value> {
    let mut value = proof(review, context, now)?;
    let [first, second] = claims(context, first, second, now)?;
    for event in [&first, &second] {
        if event.value()["payload"]["receipt_id"] != value["receipt_id"]
            || event.value()["payload"]["receipt_body"] != value["receipt_body"]
        {
            return None;
        }
    }
    value["format"] = json!("purity-signet-current-receipt-pair-v1");
    authors(&mut value, &first, &second);
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: u64 = 1_792_404_000;
    fn model(branch: &str, actor: usize) -> BrowserSignetIsolatedSettlementReview {
        BrowserSignetIsolatedSettlementReview::new(
            Some(crate::signet_settlement::isolated_settlement_test_model(
                branch, actor,
            )),
            Some(crate::signet_isolation::isolated_settlement_test_model(
                actor, "300",
            )),
            &NOW.to_string(),
        )
        .unwrap()
    }
    fn context() -> String {
        let v: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap();
        v["context"].to_string()
    }
    #[test]
    fn current_native_receipt_body_uses_agreed_gross_amounts_and_actual_block_mtps() {
        for actor in [0, 1] {
            let mut review = model("redeem", actor);
            let mtps = review.receipt_mtps();
            let result =
                proof(&mut review, &context(), NOW).expect("Native successful trade receipt");
            assert_eq!(
                result["receipt_body"]["first"]["block_mtp"],
                mtps[0].to_string()
            );
            assert_eq!(
                result["receipt_body"]["second"]["block_mtp"],
                mtps[1].to_string()
            );
            assert_eq!(
                result["receipt_body"]["settled_time_mtp"],
                mtps[0].max(mtps[1]).to_string()
            );
            assert_eq!(result["receipt_body"]["base_amount"], "100000000");
            assert_eq!(result["receipt_body"]["quote_amount"], "100000");
            for key in [
                "source_authenticated",
                "history_completeness_proved",
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
                "recovery_reactivated",
                "inventory_release_authorized",
                "receipt_authorized",
            ] {
                assert_eq!(result[key], false);
            }
        }
    }
    fn events(value: &Value, change: impl FnOnce(&mut Value)) -> [String; 2] {
        let mut body = value["receipt_body"].clone();
        change(&mut body);
        let id = purity_wire::digest("Purity/Receipt/v1", &body).unwrap();
        [1u8,2].map(|n| {
            let raw=json!({"protocol":"purity-order","protocol_version":"1","message_type":"TRADE_RECEIPT","network_context":value["network_context"],
                "author_pubkey":body[if n==1 {"maker_pubkey"} else {"taker_pubkey"}],"created_at":NOW.to_string(),"expires_at":(NOW+120).to_string(),
                "nonce":hex::encode([n+30;32]),"extensions":[],"payload":{"receipt_id":id,"receipt_body":body}});
            let mut key=[0u8;32];key[31]=n;
            crate::sign_event(&raw.to_string(),&hex::encode(key),&hex::encode([42;32]),&NOW.to_string()).unwrap()
        })
    }
    #[test]
    fn current_pair_requires_exact_active_body_distinct_authors_and_both_signature_orders() {
        for actor in [0, 1] {
            let mut review = model("redeem", actor);
            let p = proof(&mut review, &context(), NOW).unwrap();
            let [maker, taker] = events(&p, |_| {});
            for (a, b) in [(&maker, &taker), (&taker, &maker)] {
                let result = verified_pair(&mut review, &context(), a, b, NOW + 1).unwrap();
                assert_eq!(result["receipt_id"], p["receipt_id"]);
                assert_eq!(result["maker_event_id"], parse(&maker).unwrap()["event_id"]);
                assert_eq!(result["taker_event_id"], parse(&taker).unwrap()["event_id"]);
                assert_eq!(result["receipt_authorized"], false);
            }
            assert!(verified_pair(&mut review, &context(), &maker, &maker, NOW + 1).is_none());
        }
    }
    #[test]
    fn signed_claims_can_remain_valid_when_their_chain_points_are_not_currently_proved() {
        for leg in ["first", "second"] {
            for field in [
                "funding_txid",
                "funding_vout",
                "redeem_txid",
                "block_hash",
                "block_height",
                "block_mtp",
            ] {
                let mut review = model("redeem", 0);
                let p = proof(&mut review, &context(), NOW).unwrap();
                let [a, b] = events(&p, |body| {
                    body[leg][field] = match field {
                        "funding_vout" | "block_height" => json!("123"),
                        "block_mtp" => json!("1900000000"),
                        _ => json!("ab".repeat(32)),
                    };
                    body["settled_time_mtp"] = json!(number(&body["first"]["block_mtp"])
                        .unwrap()
                        .max(number(&body["second"]["block_mtp"]).unwrap())
                        .to_string());
                });
                assert!(
                    claims(&context(), &a, &b, NOW).is_some(),
                    "signed claim {leg}/{field}"
                );
                assert!(
                    verified_pair(&mut review, &context(), &a, &b, NOW).is_none(),
                    "active proof {leg}/{field}"
                );
            }
        }
    }
    #[test]
    fn refunds_expiry_clock_rollback_and_bad_signatures_never_prove_receipts() {
        let mut refund = model("refund", 0);
        assert!(proof(&mut refund, &context(), NOW).is_none());
        let mut review = model("redeem", 0);
        let p = proof(&mut review, &context(), NOW).unwrap();
        let [a, b] = events(&p, |_| {});
        assert!(claims(&context(), &a, &b, NOW - 1).is_none());
        assert!(claims(&context(), &a, &b, NOW + 120).is_none());
        let mut broken = parse(&a).unwrap();
        broken["signature"] = json!("00".repeat(64));
        assert!(claims(&context(), &broken.to_string(), &b, NOW).is_none());
        assert!(proof(&mut review, &context(), NOW + 1).is_some());
        assert!(proof(&mut review, &context(), NOW).is_none());
        assert!(proof(&mut review, &context(), NOW + 30).is_none());
    }
    #[test]
    fn model_vector_emits_only_public_receipt_body_and_normal_signed_events() {
        let mut review = model("redeem", 0);
        let p = proof(&mut review, &context(), NOW).unwrap();
        let [maker, taker] = events(&p, |_| {});
        let v = json!({"warning":"Synthetic cfg(test) high-chain facts; actual original signatures and verified-prefix MTP; public scalar 1/2 test keys; not public Signet settlement",
            "context_json":context(),"proof":p,"maker_event_json":maker,"taker_event_json":taker,"now_utc":NOW.to_string()});
        let expected: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-receipt-model-v1.json"
        ))
        .unwrap();
        assert_eq!(v, expected);
        assert!(!v.to_string().contains("secret_hex"));
        assert!(!v.to_string().contains("preimage"));
        if let Ok(directory) = std::env::var("PURITY_SIGNET_RECEIPT_TEST_OUTPUT") {
            std::fs::write(
                std::path::Path::new(&directory).join("receipt.json"),
                v.to_string(),
            )
            .unwrap();
        }
    }
}
