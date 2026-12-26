use crate::network;
use crate::{
    signet_isolation::BrowserSignetFundingIsolationReview,
    signet_settlement::BrowserSignetSettlementReview,
};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native Signet isolated settlement")
}
fn integer(value: &Value) -> Option<u64> {
    purity_wire::uint(value).ok()
}
struct Link {
    leg: String,
    chain: String,
    expires: u64,
}
fn link(settlement: &Value, funding: &Value, now: u64) -> Option<Link> {
    if settlement["format"] != "purity-signet-settlement-review-v1"
        || funding["format"] != "purity-signet-funding-isolation-review-v1"
        || settlement["network"] != network::name()
        || funding["network"] != network::name()
        || settlement["decision"] != "passes_declared_signet_settlement_assumptions"
        || funding["funding_confirmed"] != false
        || funding["signing_authorized"] != false
        || integer(&settlement["checked_at_utc"])? != now
        || integer(&funding["checked_at_utc"])? != now
    {
        return None;
    }
    for value in [settlement, funding] {
        for name in [
            "source_authenticated",
            "history_completeness_proved",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ] {
            if value[name] != false {
                return None;
            }
        }
    }
    let binding = &funding["binding"];
    let leg = binding["leg"].as_str()?;
    let other = match leg {
        "first" => "second",
        "second" => "first",
        _ => return None,
    };
    let local = &settlement[leg];
    let remote = &settlement[other];
    let chain = binding["chain"].as_str()?;
    let opposite = match chain {
        "bitcoin" => "purity",
        "purity" => "bitcoin",
        _ => return None,
    };
    if binding["binding_type"] != "frozen"
        || binding != &local["binding"]
        || binding["trade_id"] != settlement["trade_id"]
        || binding["agreement_id"] != settlement["agreement_id"]
        || binding["accept_event_id"] != settlement["accept_event_id"]
        || binding["local_author_pubkey"] != settlement["local_author_pubkey"]
        || local["chain"] != chain
        || remote["chain"] != opposite
        || local["funding_txid"] != binding["outpoint_txid"]
        || local["funding_vout"] != binding["outpoint_vout"]
        || local["funding_wtxid"] != binding["funding_wtxid"]
        || binding["funding_wtxid"].as_str()?.is_empty()
    {
        return None;
    }
    for (name, contract) in [("intended", local), ("opposite", remote)] {
        let tip = &funding["tips"][name];
        if tip["tip_hash"] != contract["tip_hash"]
            || tip["height"] != contract["tip_height"]
            || tip["segment_work"] != contract["tip_chainwork"]
        {
            return None;
        }
    }
    let height = integer(&local["creation_height"])?;
    for input in funding["inputs"].as_array()? {
        let proof = &input["isolation"]["proof"];
        let created = integer(&proof["creation_height"])?;
        if created > height
            || created == height && proof["creation_block"] != local["creation_block_hash"]
        {
            return None;
        }
    }
    let expires = integer(&settlement["expires_at_utc"])?.min(integer(&funding["expires_at_utc"])?);
    (now <= expires).then(|| Link {
        leg: leg.into(),
        chain: chain.into(),
        expires,
    })
}

#[wasm_bindgen]
pub struct BrowserSignetIsolatedSettlementReview {
    settlement: BrowserSignetSettlementReview,
    funding: BrowserSignetFundingIsolationReview,
    request_id: String,
    created: u64,
    checked: u64,
    expires: u64,
}
#[wasm_bindgen]
impl BrowserSignetIsolatedSettlementReview {
    #[wasm_bindgen(constructor)]
    pub fn new(
        settlement: Option<BrowserSignetSettlementReview>,
        funding: Option<BrowserSignetFundingIsolationReview>,
        now_utc: &str,
    ) -> Result<Self, JsValue> {
        let now = integer(&json!(now_utc)).ok_or_else(invalid)?;
        Self::compose(
            settlement.ok_or_else(invalid)?,
            funding.ok_or_else(invalid)?,
            now,
        )
        .ok_or_else(invalid)
    }
    pub fn finish(&mut self, now_utc: &str) -> Result<String, JsValue> {
        let value = self
            .value(integer(&json!(now_utc)).ok_or_else(invalid)?)
            .ok_or_else(invalid)?;
        serde_json::to_string(&value).map_err(|_| invalid())
    }
}
impl BrowserSignetIsolatedSettlementReview {
    pub(super) fn receipt_mtps(&self) -> [u64; 2] {
        self.settlement.receipt_mtps()
    }

    fn compose(
        mut settlement: BrowserSignetSettlementReview,
        mut funding: BrowserSignetFundingIsolationReview,
        now: u64,
    ) -> Option<Self> {
        let (s, f) = (settlement.finish_value(now)?, funding.complete(now)?);
        let bound = link(&s, &f, now)?;
        let request_id = purity_wire::digest("Purity/SignetIsolatedSettlement/v1", &json!({"settlement_request_id":s["request_id"],"funding_isolation_request_id":f["request_id"],"created_at_utc":now.to_string()})).ok()?;
        Some(Self {
            settlement,
            funding,
            request_id,
            created: now,
            checked: now,
            expires: bound.expires,
        })
    }
    pub(super) fn value(&mut self, now: u64) -> Option<Value> {
        if now < self.checked || now > self.expires {
            return None;
        }
        let (s, f) = (
            self.settlement.finish_value(now)?,
            self.funding.complete(now)?,
        );
        let bound = link(&s, &f, now)?;
        if bound.expires != self.expires {
            return None;
        }
        let mut result = json!({"format":"purity-signet-isolated-settlement-review-v1","network":network::name(),"request_id":self.request_id,
            "trade_id":s["trade_id"],"agreement_id":s["agreement_id"],"accept_event_id":s["accept_event_id"],"local_author_pubkey":s["local_author_pubkey"],
            "local_leg":bound.leg,"local_chain":bound.chain,"input_isolation_scope":"local_funding_only","local_funding_inclusion_bound":true,
            "outcome":s["outcome"],"settlement":s,"funding_isolation":f,"created_at_utc":self.created.to_string(),"checked_at_utc":now.to_string(),"expires_at_utc":self.expires.to_string(),
            "decision":"passes_declared_signet_isolated_settlement_assumptions"});
        for name in [
            "source_authenticated",
            "history_completeness_proved",
            "signing_authorized",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ] {
            result[name] = json!(false);
        }
        self.checked = now;
        Some(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: u64 = 1_792_404_000;
    #[test]
    fn commitment_matches_independent_tagged_hash_vector() {
        let v: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-isolated-settlement-digest-v1.json"
        ))
        .unwrap();
        assert_eq!(
            purity_wire::digest(v["tag"].as_str().unwrap(), &v["body"]).unwrap(),
            v["expected_request_id"].as_str().unwrap()
        );
        assert_eq!(
            purity_wire::canonical(&v["body"]).unwrap(),
            v["canonical_utf8"].as_str().unwrap().as_bytes()
        );
    }
    fn model(
        branch: &str,
        actor: usize,
        age: &str,
    ) -> (
        BrowserSignetSettlementReview,
        BrowserSignetFundingIsolationReview,
    ) {
        (
            crate::signet_settlement::isolated_settlement_test_model(branch, actor),
            crate::signet_isolation::isolated_settlement_test_model(actor, age),
        )
    }
    #[test]
    fn preverified_models_bind_both_branches_and_local_legs_without_money_authority() {
        for branch in ["redeem", "refund"] {
            for actor in [0, 1] {
                let (s, f) = model(branch, actor, "300");
                let mut review = BrowserSignetIsolatedSettlementReview::compose(s, f, NOW).unwrap();
                let first = review.value(NOW).unwrap();
                assert_eq!(
                    first["local_leg"],
                    if actor == 0 { "first" } else { "second" }
                );
                assert_eq!(
                    first["local_chain"],
                    if actor == 0 { "purity" } else { "bitcoin" }
                );
                assert_eq!(
                    first["outcome"],
                    if branch == "redeem" {
                        "redeemed"
                    } else {
                        "refunded"
                    }
                );
                assert_eq!(first["input_isolation_scope"], "local_funding_only");
                assert_eq!(first["expires_at_utc"], (NOW + 30).to_string());
                for k in [
                    "source_authenticated",
                    "history_completeness_proved",
                    "signing_authorized",
                    "funds_authorized",
                    "broadcast_authorized",
                    "secret_exposure_authorized",
                    "recovery_reactivated",
                    "inventory_release_authorized",
                    "receipt_authorized",
                ] {
                    assert_eq!(first[k], false);
                }
                let expected=purity_wire::digest("Purity/SignetIsolatedSettlement/v1",&json!({"settlement_request_id":first["settlement"]["request_id"],"funding_isolation_request_id":first["funding_isolation"]["request_id"],"created_at_utc":NOW.to_string()})).unwrap();
                assert_eq!(first["request_id"], expected);
                let later = review.value(NOW + 1).unwrap();
                assert_eq!(later["request_id"], first["request_id"]);
                assert_eq!(later["expires_at_utc"], first["expires_at_utc"]);
                assert_eq!(later["settlement"]["utc_upper"], (NOW + 1).to_string());
                assert_eq!(
                    later["funding_isolation"]["checked_at_utc"],
                    (NOW + 1).to_string()
                );
                assert!(review.value(NOW).is_none());
                assert!(review.value(NOW + 31).is_none());
                assert!(review.value(NOW + 30).is_some());
                assert!(!serde_json::to_string(&first)
                    .unwrap()
                    .contains("signed_tx_hex"));
            }
        }
    }
    #[test]
    fn original_shorter_isolation_deadline_cannot_be_renewed() {
        let (s, f) = model("refund", 1, "101");
        let mut review = BrowserSignetIsolatedSettlementReview::compose(s, f, NOW).unwrap();
        assert_eq!(
            review.value(NOW).unwrap()["expires_at_utc"],
            (NOW + 1).to_string()
        );
        assert!(review.value(NOW + 2).is_none());
        assert!(review.value(NOW + 1).is_some());
    }
    #[test]
    fn composition_rejects_opposite_actor_and_incomplete_original_input_coverage() {
        let (s, _) = model("redeem", 0, "300");
        let (_, f) = model("redeem", 1, "300");
        assert!(BrowserSignetIsolatedSettlementReview::compose(s, f, NOW).is_none());
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap();
        let c = &vectors["cases"][0];
        let r = json!({"chain":c["chain"],"context_json":vectors["context"].to_string(),"actor":c["actor"],"binding":c["frozen"],"policy":{"min_input_depth":"3","intended_min_depth":"100","opposite_min_depth":"6","max_tip_age_seconds":"300"}});
        let funding =
            BrowserSignetFundingIsolationReview::new(&r.to_string(), &NOW.to_string()).unwrap();
        let (s, _) = model("redeem", 0, "300");
        assert!(BrowserSignetIsolatedSettlementReview::compose(s, funding, NOW).is_none());
    }
    #[test]
    fn linkage_rejects_changed_binding_either_tip_identity_work_and_parent_authority() {
        let (mut s, mut f) = model("redeem", 0, "300");
        let a = s.finish_value(NOW).unwrap();
        let b = f.complete(NOW).unwrap();
        assert!(link(&a, &b, NOW).is_some());
        for path in [
            "/binding/leg",
            "/binding/chain",
            "/binding/outpoint_txid",
            "/binding/outpoint_vout",
            "/binding/funding_wtxid",
            "/binding/trade_id",
            "/binding/agreement_id",
            "/binding/accept_event_id",
            "/binding/local_author_pubkey",
            "/binding/amount_sat",
            "/binding/script_pubkey",
            "/binding/frozen_at_utc",
            "/tips/intended/tip_hash",
            "/tips/intended/height",
            "/tips/intended/segment_work",
            "/tips/opposite/tip_hash",
            "/tips/opposite/height",
            "/tips/opposite/segment_work",
            "/format",
            "/network",
        ] {
            let mut changed = b.clone();
            *changed.pointer_mut(path).unwrap() = json!("changed");
            assert!(link(&a, &changed, NOW).is_none(), "{path}");
        }
        for k in [
            "source_authenticated",
            "history_completeness_proved",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ] {
            let mut changed = a.clone();
            changed[k] = json!(true);
            assert!(link(&changed, &b, NOW).is_none(), "settlement {k}");
            let mut changed = b.clone();
            changed[k] = json!(true);
            assert!(link(&a, &changed, NOW).is_none(), "funding {k}");
        }
        let mut late = b.clone();
        late["inputs"][0]["isolation"]["proof"]["creation_height"] = json!("327125");
        assert!(link(&a, &late, NOW).is_none());
        let mut same = b.clone();
        same["inputs"][0]["isolation"]["proof"]["creation_height"] =
            a["first"]["creation_height"].clone();
        assert!(link(&a, &same, NOW).is_none());
        same["inputs"][0]["isolation"]["proof"]["creation_block"] =
            a["first"]["creation_block_hash"].clone();
        assert!(link(&a, &same, NOW).is_some());
        for k in ["signing_authorized", "funding_confirmed"] {
            let mut changed = b.clone();
            changed[k] = json!(true);
            assert!(link(&a, &changed, NOW).is_none());
        }
        for (which, k) in [
            (true, "checked_at_utc"),
            (false, "checked_at_utc"),
            (true, "expires_at_utc"),
            (false, "expires_at_utc"),
        ] {
            let mut x = a.clone();
            let mut y = b.clone();
            if which {
                x[k] = json!("0");
            } else {
                y[k] = json!("0");
            }
            assert!(link(&x, &y, NOW).is_none());
        }
    }
}
