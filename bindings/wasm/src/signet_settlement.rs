use crate::network;
use crate::risk::chainwork;
use crate::{script_scan::BrowserSignetConfirmedSpend, signet_history::BrowserSignetHistoryReview};
use purity_swap::{
    evaluate_settlement, SettlementChainEvidence, SettlementChainRisk, SettlementOutcome,
    SettlementPolicy, SettlementReview,
};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Signet dual-chain settlement review")
}
fn uint(value: &str) -> Option<u64> {
    purity_wire::uint(&Value::String(value.into())).ok()
}
fn number(value: &Value) -> Option<u64> {
    purity_wire::uint(value).ok()
}
fn hash(value: &Value) -> Option<[u8; 32]> {
    hex::decode(value.as_str()?).ok()?.try_into().ok()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChainPolicy {
    min_confirmations: String,
    min_chainwork_delta: String,
    max_recent_reorg_depth: String,
    max_age: String,
}
impl ChainPolicy {
    fn risk(&self) -> Option<SettlementChainRisk> {
        Some(SettlementChainRisk {
            min_confirmations: uint(&self.min_confirmations)?.try_into().ok()?,
            min_chainwork_delta: chainwork(&self.min_chainwork_delta)?,
            max_recent_reorg_depth: uint(&self.max_recent_reorg_depth)?.try_into().ok()?,
            max_age: uint(&self.max_age)?,
        })
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    first: ChainPolicy,
    second: ChainPolicy,
    max_clock_uncertainty: String,
    max_first_amount: String,
    max_second_amount: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bindings {
    first: Value,
    second: Value,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    context_json: String,
    actor: String,
    bindings: Bindings,
    policy: Policy,
    utc_lower: String,
    utc_upper: String,
}

fn review_inputs(
    request: &Request,
    contracts: &[Value; 2],
    histories: &[Value; 2],
    now: u64,
) -> Option<(Value, u64, SettlementReview)> {
    let context: Value = serde_json::from_str(&request.context_json).ok()?;
    let terms = &context["accept"]["payload"]["settlement"];
    let policy = SettlementPolicy {
        first: request.policy.first.risk()?,
        second: request.policy.second.risk()?,
        max_clock_uncertainty: uint(&request.policy.max_clock_uncertainty)?,
    };
    let lower = uint(&request.utc_lower)?;
    let upper = uint(&request.utc_upper)?;
    if upper != now
        || policy.max_clock_uncertainty > number(&terms["risk"]["clock_uncertainty_seconds"])?
    {
        return None;
    }
    let mut evidence = Vec::new();
    let mut expires = u64::MAX;
    for (index, (contract, history)) in contracts.iter().zip(histories).enumerate() {
        let name = if index == 0 { "first" } else { "second" };
        let risk = if index == 0 {
            &policy.first
        } else {
            &policy.second
        };
        let bound = &contract["binding"];
        let signed = terms["risk"]["chains"]
            .as_array()?
            .iter()
            .find(|c| c["chain_profile"] == bound["chain_profile"])?;
        let amount_limit = if index == 0 {
            &request.policy.max_first_amount
        } else {
            &request.policy.max_second_amount
        };
        if contract["format"] != "purity-signet-contract-spend-v1"
            || contract["network"] != network::name()
            || contract["spend_semantics"] != "agreed_htlc"
            || bound["leg"] != name
            || bound["local_author_pubkey"] != request.actor
            || bound["trade_id"] != contracts[0]["binding"]["trade_id"]
            || bound["agreement_id"] != contracts[0]["binding"]["agreement_id"]
            || bound["accept_event_id"] != context["accept"]["event_id"]
            || number(&bound["amount_sat"])? > uint(amount_limit)?
            || u64::from(risk.min_confirmations) < number(&signed["min_confirmations"])?
            || risk.min_chainwork_delta < number(&signed["min_chainwork_delta"])?.into()
            || history["format"] != "purity-signet-history-review-v1"
            || history["declared_proofs_complete"] != true
            || history["observation_fault"] != false
            || number(&history["unanchored_spend_count"])? != 0
            || history["chain"] != contract["chain"]
            || history["funding_txid"] != contract["funding_txid"]
            || history["funding_vout"] != contract["funding_vout"]
            || history["tip_hash"] != contract["tip_hash"]
            || history["tip_height"] != contract["tip_height"]
            || history["tip_segment_work"] != contract["tip_chainwork"]
            || history["observed_at_utc"] != contract["observed_at_utc"]
            || number(&history["checked_at_utc"])? != now
            || number(&contract["checked_at_utc"])? != now
            || contract["spend"]["agreed_payment"] != true
            || !matches!(
                contract["spend"]["branch"].as_str(),
                Some("redeem" | "refund")
            )
            || contract["spend"]["branch"] == "redeem"
                && contract["spend"]["secret_publicly_observed"] != true
            || contract["spend"]["branch"] == "refund" && contract["spend"]["refund_mature"] != true
        {
            return None;
        }
        for flags in [contract, history] {
            for k in [
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
                "recovery_reactivated",
                "inventory_release_authorized",
                "receipt_authorized",
            ] {
                if flags[k] != false {
                    return None;
                }
            }
        }
        evidence.push(SettlementChainEvidence {
            profile: hash(&bound["chain_profile"])?,
            tip: hash(&contract["tip_hash"])?,
            funding_txid: hash(&contract["funding_txid"])?,
            funding_vout: number(&contract["funding_vout"])?.try_into().ok()?,
            spending_txid: hash(&contract["spend_txid"])?,
            spending_block: hash(&contract["spend_block_hash"])?,
            refund: contract["spend"]["branch"] == "refund",
            confirmations: number(&contract["spend_confirmations"])?.try_into().ok()?,
            chainwork_delta: hash(&contract["spend_chainwork_delta"])?,
            recent_reorg_depth: number(&history["conservative_reorg_depth"])?
                .try_into()
                .ok()?,
            observed_utc: number(&contract["observed_at_utc"])?,
        });
        expires = expires
            .min(number(&contract["expires_at_utc"])?)
            .min(number(&history["expires_at_utc"])?)
            .min(number(&contract["observed_at_utc"])?.checked_add(risk.max_age)?);
    }
    let checked = evaluate_settlement(&policy, &evidence[0], &evidence[1], lower, upper).ok()?;
    if now > expires {
        return None;
    }
    Some((
        json!({"outcome":match checked.outcome {SettlementOutcome::Redeemed=>"redeemed",SettlementOutcome::Refunded=>"refunded"},"first_verified_reorg_floor":evidence[0].recent_reorg_depth.to_string(),"second_verified_reorg_floor":evidence[1].recent_reorg_depth.to_string()}),
        expires,
        checked,
    ))
}

#[wasm_bindgen]
pub struct BrowserSignetSettlementReview {
    summary: Value,
    checked: u64,
    expires: u64,
    risk_review: SettlementReview,
    receipt_mtps: [u64; 2],
}
#[wasm_bindgen]
impl BrowserSignetSettlementReview {
    #[wasm_bindgen(constructor)]
    pub fn new(
        request_json: &str,
        first: &mut BrowserSignetConfirmedSpend,
        second: &mut BrowserSignetConfirmedSpend,
        first_history: &mut BrowserSignetHistoryReview,
        second_history: &mut BrowserSignetHistoryReview,
        now_utc: &str,
    ) -> Result<BrowserSignetSettlementReview, JsValue> {
        let raw =
            purity_wire::parse_local_strict(request_json.as_bytes()).map_err(|_| invalid())?;
        let request: Request = serde_json::from_value(raw.clone()).map_err(|_| invalid())?;
        let now = uint(now_utc).ok_or_else(invalid)?;
        let receipt_mtps = [
            first.receipt_mtp().ok_or_else(invalid)?,
            second.receipt_mtp().ok_or_else(invalid)?,
        ];
        let (first, first_history) = first.settlement_input(
            &request.context_json,
            &request.actor,
            &request.bindings.first.to_string(),
            first_history,
            now_utc,
        )?;
        let (second, second_history) = second.settlement_input(
            &request.context_json,
            &request.actor,
            &request.bindings.second.to_string(),
            second_history,
            now_utc,
        )?;
        let (outcome, expires, risk_review) = review_inputs(
            &request,
            &[first.clone(), second.clone()],
            &[first_history.clone(), second_history.clone()],
            now,
        )
        .ok_or_else(invalid)?;
        let request_id =
            purity_wire::digest("Purity/SignetSettlementReview/v1", &raw).map_err(|_| invalid())?;
        Ok(Self {
            summary: json!({"format":"purity-signet-settlement-review-v1","network":network::name(),"request_id":request_id,"trade_id":first["binding"]["trade_id"],"agreement_id":first["binding"]["agreement_id"],"accept_event_id":first["binding"]["accept_event_id"],"local_author_pubkey":request.actor,"outcome":outcome["outcome"],"first":first,"second":second,"history":{"first":first_history,"second":second_history},"policy":raw["policy"],"utc_lower":request.utc_lower,"utc_upper":request.utc_upper,"first_verified_reorg_floor":outcome["first_verified_reorg_floor"],"second_verified_reorg_floor":outcome["second_verified_reorg_floor"],"decision":"passes_declared_signet_settlement_assumptions","checked_at_utc":now_utc,"expires_at_utc":expires.to_string(),"source_authenticated":false,"history_completeness_proved":false,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
            checked: now,
            expires,
            risk_review,
            receipt_mtps,
        })
    }
    pub fn finish(&mut self, now_utc: &str) -> Result<String, JsValue> {
        let now = uint(now_utc).ok_or_else(invalid)?;
        let value = self.finish_value(now).ok_or_else(invalid)?;
        serde_json::to_string(&value).map_err(|_| invalid())
    }
}
impl BrowserSignetSettlementReview {
    pub(super) fn receipt_mtps(&self) -> [u64; 2] {
        self.receipt_mtps
    }

    pub(super) fn finish_value(&mut self, now: u64) -> Option<Value> {
        if !self.current(now) {
            return None;
        }
        let width = self
            .risk_review
            .utc_upper
            .checked_sub(self.risk_review.utc_lower)?;
        let lower = now.checked_sub(width)?;
        evaluate_settlement(
            &self.risk_review.policy,
            &self.risk_review.first,
            &self.risk_review.second,
            lower,
            now,
        )
        .ok()?;
        self.checked = now;
        self.summary["utc_lower"] = json!(lower.to_string());
        self.summary["utc_upper"] = json!(now.to_string());
        self.summary["checked_at_utc"] = json!(now.to_string());
        Some(self.summary.clone())
    }
    fn current(&self, now: u64) -> bool {
        now >= self.checked && now <= self.expires
    }
}

#[cfg(test)]
pub(super) fn isolated_settlement_test_model(
    branch: &str,
    actor: usize,
) -> BrowserSignetSettlementReview {
    let (request, [mut first, mut second], [mut first_history, mut second_history]) =
        tests::model(branch, actor);
    let mut review = BrowserSignetSettlementReview::new(
        &request.to_string(),
        &mut first,
        &mut second,
        &mut first_history,
        &mut second_history,
        "1792404000",
    )
    .unwrap();
    // Only this cfg(test) model replaces verified chain facts; no public path accepts these declarations.
    for (i, name) in ["first", "second"].into_iter().enumerate() {
        let tip = if i == actor { [0xa1; 32] } else { [0xb2; 32] };
        review.summary[name]["tip_hash"] = json!(hex::encode(tip));
        review.summary[name]["tip_height"] = json!("327130");
        review.summary[name]["tip_chainwork"] = json!(hex::encode([1; 32]));
        review.summary[name]["creation_height"] = json!("327124");
        review.summary[name]["funding_confirmations"] = json!("7");
        review.summary[name]["spend_height"] = json!("327125");
        review.summary[name]["spend_confirmations"] = json!("6");
        review.summary[name]["creation_block_hash"] = json!(hex::encode([0xc5 + i as u8; 32]));
        review.summary["history"][name]["tip_hash"] = json!(hex::encode(tip));
        review.summary["history"][name]["tip_height"] = json!("327130");
        review.summary["history"][name]["tip_segment_work"] = json!(hex::encode([1; 32]));
        if i == 0 {
            review.risk_review.first.tip = tip;
            review.risk_review.first.confirmations = 6;
        } else {
            review.risk_review.second.tip = tip;
            review.risk_review.second.confirmations = 6;
        }
    }
    review
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: u64 = 1792404000;
    pub(super) fn model(
        branch: &str,
        actor: usize,
    ) -> (
        Value,
        [BrowserSignetConfirmedSpend; 2],
        [BrowserSignetHistoryReview; 2],
    ) {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        let (mut a, ap) = BrowserSignetConfirmedSpend::settlement_test_model(&cases[0], branch);
        let (mut b, bp) = BrowserSignetConfirmedSpend::settlement_test_model(&cases[1], branch);
        let history = |p: &mut BrowserSignetConfirmedSpend,
                       path: &crate::chain::BrowserSignetHeaderPath| {
            let s: Value = serde_json::from_str(&p.finish(&NOW.to_string()).unwrap()).unwrap();
            let request = json!({"prior_tips":[{"tip_hash":s["tip_hash"],"tip_height":s["tip_height"],"segment_work":s["tip_chainwork"],"observed_at_utc":NOW.to_string()}],"anchors":[],"prior_reorg_depth":"0","observation_fault":false,"unanchored_spend_count":"0"});
            let mut h = p
                .review_history(&request.to_string(), &NOW.to_string())
                .unwrap();
            h.add_path(path).unwrap();
            h
        };
        let ah = history(&mut a, &ap);
        let bh = history(&mut b, &bp);
        let chain = json!({"min_confirmations":"1","min_chainwork_delta":"0","max_recent_reorg_depth":"0","max_age":"30"});
        (
            json!({"context_json":vectors["context"].to_string(),"actor":cases[actor]["actor"],"bindings":{"first":cases[0][if actor==0 {"frozen"} else {"notice"}],"second":cases[1][if actor==1 {"frozen"} else {"notice"}]},"policy":{"first":chain,"second":chain,"max_clock_uncertainty":"2","max_first_amount":"1000000000000","max_second_amount":"1000000000000"},"utc_lower":(NOW-1).to_string(),"utc_upper":NOW.to_string()}),
            [a, b],
            [ah, bh],
        )
    }
    #[test]
    fn synthetic_signet_settlement_models_compose_two_contracts_and_histories_without_chain_credit()
    {
        for branch in ["redeem", "refund"] {
            for actor in [0, 1] {
                let (request, [mut a, mut b], [mut ah, mut bh]) = model(branch, actor);
                let mut review = BrowserSignetSettlementReview::new(
                    &request.to_string(),
                    &mut a,
                    &mut b,
                    &mut ah,
                    &mut bh,
                    &NOW.to_string(),
                )
                .unwrap();
                let out: Value =
                    serde_json::from_str(&review.finish(&NOW.to_string()).unwrap()).unwrap();
                assert_eq!(
                    out["outcome"],
                    if branch == "redeem" {
                        "redeemed"
                    } else {
                        "refunded"
                    }
                );
                assert_eq!(out["first"]["spend"]["branch"], branch);
                assert_eq!(out["second"]["spend"]["branch"], branch);
                assert_eq!(out["expires_at_utc"], (NOW + 30).to_string());
                assert!(review.current(NOW + 30));
                assert!(!review.current(NOW + 31));
                assert!(!review.current(NOW - 1));
                let later: Value =
                    serde_json::from_str(&review.finish(&(NOW + 1).to_string()).unwrap()).unwrap();
                assert_eq!(later["utc_upper"], (NOW + 1).to_string());
                assert_eq!(later["utc_lower"], NOW.to_string());
                assert!(!review.current(NOW));
                let raw: Value =
                    purity_wire::parse_local_strict(request.to_string().as_bytes()).unwrap();
                assert_eq!(
                    out["request_id"],
                    purity_wire::digest("Purity/SignetSettlementReview/v1", &raw).unwrap()
                );
                for k in [
                    "funds_authorized",
                    "broadcast_authorized",
                    "secret_exposure_authorized",
                    "recovery_reactivated",
                    "inventory_release_authorized",
                    "receipt_authorized",
                    "source_authenticated",
                    "history_completeness_proved",
                ] {
                    assert_eq!(out[k], false);
                }
                assert!(!out.to_string().contains("signed_tx_hex"));
                assert!(!out.to_string().contains("preimage"));
            }
        }
    }
    fn inputs() -> (Value, [Value; 2], [Value; 2]) {
        let (raw, [mut a, mut b], [mut ah, mut bh]) = model("redeem", 0);
        let r: Request = serde_json::from_value(raw.clone()).unwrap();
        let (a, ah) = a
            .settlement_input(
                &r.context_json,
                &r.actor,
                &r.bindings.first.to_string(),
                &mut ah,
                &NOW.to_string(),
            )
            .unwrap();
        let (b, bh) = b
            .settlement_input(
                &r.context_json,
                &r.actor,
                &r.bindings.second.to_string(),
                &mut bh,
                &NOW.to_string(),
            )
            .unwrap();
        (raw, [a, b], [ah, bh])
    }
    #[test]
    fn settlement_policy_requires_signed_floors_work_value_and_bounded_freshness() {
        let (raw, c, h) = inputs();
        let checked = |v: Value, c: &[Value; 2], h: &[Value; 2]| {
            let r: Request = serde_json::from_value(v).unwrap();
            review_inputs(&r, c, h, NOW)
        };
        assert!(checked(raw.clone(), &c, &h).is_some());
        for (path, value) in [
            ("confirmations", "2"),
            ("work", "18446744073709551615"),
            ("age", "0"),
            ("overflow", "18446744073709551615"),
            ("value", "1"),
            ("clock", "3"),
            ("uncertainty", "1792403997"),
            ("upper", "1792404001"),
        ] {
            let mut bad = raw.clone();
            match path {
                "confirmations" => bad["policy"]["first"]["min_confirmations"] = json!(value),
                "work" => bad["policy"]["first"]["min_chainwork_delta"] = json!(value),
                "age" | "overflow" => bad["policy"]["first"]["max_age"] = json!(value),
                "value" => bad["policy"]["max_first_amount"] = json!(value),
                "clock" => bad["policy"]["max_clock_uncertainty"] = json!(value),
                "uncertainty" => bad["utc_lower"] = json!(value),
                _ => bad["utc_upper"] = json!(value),
            };
            assert!(checked(bad, &c, &h).is_none(), "{path}");
        }
        for field in ["min_confirmations", "min_chainwork_delta"] {
            let mut bad = raw.clone();
            let mut context: Value =
                serde_json::from_str(bad["context_json"].as_str().unwrap()).unwrap();
            context["accept"]["payload"]["settlement"]["risk"]["chains"][0][field] = json!("5");
            bad["context_json"] = json!(context.to_string());
            assert!(checked(bad, &c, &h).is_none());
        }
        let mut bad = c.clone();
        for v in &mut bad {
            v["observed_at_utc"] = json!((NOW - 31).to_string());
        }
        let mut old = h.clone();
        for v in &mut old {
            v["observed_at_utc"] = json!((NOW - 31).to_string());
        }
        assert!(checked(raw, &bad, &old).is_none());
    }
    #[test]
    fn settlement_work_minimum_can_require_several_mainnet_blocks() {
        let (mut raw, mut contracts, histories) = inputs();
        let block = 1u128 << 78;
        for contract in &mut contracts {
            contract["spend_chainwork_delta"] = json!(format!("{block:064x}"));
        }
        for (minimum, accepted) in [
            (block.to_string(), true),
            ((block + 1).to_string(), false),
            ((3 * block).to_string(), false),
            (format!("0{block}"), false),
            (format!("+{block}"), false),
            ("340282366920938463463374607431768211456".into(), false),
        ] {
            raw["policy"]["first"]["min_chainwork_delta"] = json!(minimum);
            let request: Request = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(
                review_inputs(&request, &contracts, &histories, NOW).is_some(),
                accepted,
                "{minimum}"
            );
        }
    }
    #[test]
    fn settlement_history_preserves_reorg_floor_and_rejects_faults_unanchored_and_mixed_branches() {
        let (raw, c, h) = inputs();
        let checked = |r: Value, c: &[Value; 2], h: &[Value; 2]| {
            review_inputs(&serde_json::from_value(r).unwrap(), c, h, NOW)
        };
        for (key, value) in [
            ("observation_fault", json!(true)),
            ("unanchored_spend_count", json!("1")),
            ("declared_proofs_complete", json!(false)),
            ("conservative_reorg_depth", json!("1")),
            ("funding_txid", json!("ff".repeat(32))),
            ("tip_hash", json!("ff".repeat(32))),
            ("observed_at_utc", json!((NOW - 1).to_string())),
        ] {
            let mut bad = h.clone();
            bad[0][key] = value;
            assert!(checked(raw.clone(), &c, &bad).is_none(), "{key}");
        }
        let mut reorg = h.clone();
        reorg[0]["conservative_reorg_depth"] = json!("1");
        let mut allowed = raw.clone();
        allowed["policy"]["first"]["max_recent_reorg_depth"] = json!("1");
        assert_eq!(
            checked(allowed, &c, &reorg).unwrap().0["first_verified_reorg_floor"],
            "1"
        );
        let mut mixed = c.clone();
        mixed[1]["spend"]["branch"] = json!("refund");
        mixed[1]["spend"]["refund_mature"] = json!(true);
        assert!(checked(raw.clone(), &mixed, &h).is_none());
        let mut wrong = c;
        wrong[1]["binding"]["leg"] = json!("first");
        assert!(checked(raw, &wrong, &h).is_none());
    }
    #[test]
    fn settlement_policy_rejects_noncanonical_and_overflowing_values_and_unknown_fields() {
        let (raw, c, h) = inputs();
        for value in [
            json!("01"),
            json!("-1"),
            json!("4294967296"),
            json!("18446744073709551616"),
            json!(1),
        ] {
            let mut bad = raw.clone();
            bad["policy"]["first"]["min_confirmations"] = value;
            if let Ok(r) = serde_json::from_value(bad) {
                assert!(review_inputs(&r, &c, &h, NOW).is_none());
            }
        }
        for object in ["policy", "bindings", ""] {
            let mut bad = raw.clone();
            if object.is_empty() {
                bad["extra"] = json!(true)
            } else {
                bad[object]["extra"] = json!(true)
            };
            assert!(serde_json::from_value::<Request>(bad).is_err());
        }
    }
}
