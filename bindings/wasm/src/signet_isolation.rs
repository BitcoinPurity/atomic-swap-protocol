use crate::network;
use crate::{chain::BrowserSignetHeaderPath, signet_contract, swap::integer};
use bitcoin::{pow::Work, BlockHash, OutPoint, ScriptBuf, Txid};
use purity_chain_backends::{ChainKind, SignetHeaderPath};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, str::FromStr};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid or incomplete Native Signet funding isolation")
}
fn uint(s: &str) -> Option<u64> {
    purity_wire::uint(&Value::String(s.into())).ok()
}
fn value_uint(v: &Value) -> Option<u64> {
    purity_wire::uint(v).ok()
}
fn point(txid: &str, vout: &str) -> Option<OutPoint> {
    Some(OutPoint::new(
        Txid::from_str(txid).ok()?,
        uint(vout)?.try_into().ok()?,
    ))
}
fn chain(s: &str) -> Option<ChainKind> {
    match s {
        "bitcoin" => Some(ChainKind::Bitcoin),
        "purity" => Some(ChainKind::Purity),
        _ => None,
    }
}
fn read_only(mut value: Value) -> Value {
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
        value[name] = json!(false);
    }
    value
}

#[derive(Clone, PartialEq, Eq)]
struct Tip {
    hash: BlockHash,
    height: u64,
    work: Work,
    mtp: u64,
}
impl Tip {
    fn from_path(path: &SignetHeaderPath) -> Self {
        Self {
            hash: path.tip_hash(),
            height: path.tip_height(),
            work: path.segment_work(),
            mtp: path.tip_mtp(),
        }
    }
    fn value(&self) -> Value {
        json!({"tip_hash":self.hash.to_string(),"height":self.height.to_string(),"segment_work":hex::encode(self.work.to_be_bytes()),"mtp":self.mtp.to_string()})
    }
}
#[derive(Clone, PartialEq, Eq)]
struct Tips {
    intended: Tip,
    opposite: Tip,
}
impl Tips {
    fn value(&self) -> Value {
        json!({"intended":self.intended.value(),"opposite":self.opposite.value()})
    }
}

// The legacy verifier has already rejected every unknown field before this projection.
#[derive(Deserialize)]
struct ProofPolicy {
    intended_min_depth: String,
    opposite_min_depth: String,
    intended_max_age_seconds: String,
    opposite_max_age_seconds: String,
}
impl ProofPolicy {
    fn value(&self) -> Value {
        json!({"intended_min_depth":self.intended_min_depth,"opposite_min_depth":self.opposite_min_depth,"intended_max_age_seconds":self.intended_max_age_seconds,"opposite_max_age_seconds":self.opposite_max_age_seconds})
    }
}
#[derive(Clone)]
struct Evidence {
    chain: ChainKind,
    opposite: ChainKind,
    point: OutPoint,
    amount: u64,
    script: ScriptBuf,
    creation: u64,
    intended_depth: u64,
    opposite_depth: u64,
    policy: Value,
    proof: Value,
    tips: Tips,
    observed: u64,
    checked: u64,
    expires: u64,
    request_id: String,
}
impl Evidence {
    fn from_verified(
        proof: Value,
        policy: ProofPolicy,
        tips: Tips,
        observed: u64,
        now: u64,
    ) -> Option<Self> {
        let mut names: Vec<_> = proof.as_object()?.keys().map(String::as_str).collect();
        names.sort_unstable();
        if names.join(",") != "amount_sat,creation_block,creation_height,format,funds_authorized,intended_chain,intended_root_block,intended_tip,mempool_status,network,opposite_chain,opposite_coinbase_txid,opposite_root_block,opposite_tip,outpoint_txid,outpoint_vout,root_height,root_txid,script_pubkey,utxo_status" { return None; }
        let intended_depth = uint(&policy.intended_min_depth)?;
        let opposite_depth = uint(&policy.opposite_min_depth)?;
        let intended_age = uint(&policy.intended_max_age_seconds)?;
        let opposite_age = uint(&policy.opposite_max_age_seconds)?;
        let expires = tips
            .intended
            .mtp
            .checked_add(intended_age)?
            .min(tips.opposite.mtp.checked_add(opposite_age)?);
        let intended = chain(proof["intended_chain"].as_str()?)?;
        let opposite = chain(proof["opposite_chain"].as_str()?)?;
        let point = point(
            proof["outpoint_txid"].as_str()?,
            proof["outpoint_vout"].as_str()?,
        )?;
        let root = value_uint(&proof["root_height"])?;
        let creation = value_uint(&proof["creation_height"])?;
        if intended == opposite
            || point.is_null()
            || proof["format"] != "purity-signet-input-isolation-v1"
            || proof["network"] != network::name()
            || proof["funds_authorized"] != false
            || proof["utxo_status"] != "unknown"
            || proof["mempool_status"] != "unknown"
            || proof["intended_tip"] != tips.intended.hash.to_string()
            || proof["opposite_tip"] != tips.opposite.hash.to_string()
            || root <= network::selected().activation_height()
            || creation < root
            || creation > tips.intended.height
            || intended_depth == 0
            || opposite_depth == 0
            || intended_age == 0
            || opposite_age == 0
            || tips.intended.height.checked_sub(root)?.checked_add(1)? < intended_depth.max(100)
            || tips.opposite.height.checked_sub(root)?.checked_add(1)? < opposite_depth
            || observed < tips.intended.mtp.max(tips.opposite.mtp)
            || now < observed
            || now > expires
        {
            return None;
        }
        let policy = policy.value();
        let body = json!({"proof":proof,"policy":policy,"tips":tips.value(),"observed_at_utc":observed.to_string(),"expires_at_utc":expires.to_string()});
        Some(Self {
            chain: intended,
            opposite,
            point,
            amount: value_uint(&proof["amount_sat"])?,
            script: ScriptBuf::from_bytes(hex::decode(proof["script_pubkey"].as_str()?).ok()?),
            creation,
            intended_depth,
            opposite_depth,
            policy,
            proof,
            tips,
            observed,
            checked: now,
            expires,
            request_id: purity_wire::digest("Purity/SignetInputIsolation/v1", &body).ok()?,
        })
    }
    fn current(&self, now: u64) -> bool {
        now >= self.checked && now <= self.expires
    }
    fn value(&self, now: u64) -> Value {
        read_only(
            json!({"format":"purity-signet-native-input-isolation-v1","network":network::name(),"request_id":self.request_id,"proof":self.proof,"policy":self.policy,"tips":self.tips.value(),"observed_at_utc":self.observed.to_string(),"checked_at_utc":now.to_string(),"expires_at_utc":self.expires.to_string()}),
        )
    }
}
#[wasm_bindgen]
pub struct BrowserSignetInputIsolation {
    evidence: Evidence,
}
impl BrowserSignetInputIsolation {
    pub(super) fn build(
        intended: &BrowserSignetHeaderPath,
        opposite: &BrowserSignetHeaderPath,
        observed: &str,
        now: &str,
        request: &str,
    ) -> Result<Self, JsValue> {
        let proof = serde_json::from_str(&intended.verify_input_isolation(opposite, now, request)?)
            .map_err(|_| invalid())?;
        let policy = serde_json::from_str(request).map_err(|_| invalid())?;
        let observed = integer(observed)?;
        intended
            .path
            .check_header_clock(observed)
            .map_err(|_| invalid())?;
        opposite
            .path
            .check_header_clock(observed)
            .map_err(|_| invalid())?;
        let evidence = Evidence::from_verified(
            proof,
            policy,
            Tips {
                intended: Tip::from_path(&intended.path),
                opposite: Tip::from_path(&opposite.path),
            },
            observed,
            integer(now)?,
        )
        .ok_or_else(invalid)?;
        Ok(Self { evidence })
    }
}
#[wasm_bindgen]
impl BrowserSignetInputIsolation {
    pub fn finish(&mut self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        if !self.evidence.current(now) {
            return Err(invalid());
        }
        let out = self.evidence.value(now);
        self.evidence.checked = now;
        Ok(out.to_string())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FundingPolicy {
    min_input_depth: String,
    intended_min_depth: String,
    opposite_min_depth: String,
    max_tip_age_seconds: String,
}
impl FundingPolicy {
    fn valid(&self) -> bool {
        matches!(uint(&self.min_input_depth), Some(n) if n > 0 && n <= u64::from(u32::MAX))
            && matches!(uint(&self.intended_min_depth), Some(n) if n > 0)
            && matches!(uint(&self.opposite_min_depth), Some(n) if n > 0)
            && matches!(uint(&self.max_tip_age_seconds), Some(n) if n > 0)
    }
    fn value(&self) -> Value {
        json!({"min_input_depth":self.min_input_depth,"intended_min_depth":self.intended_min_depth,"opposite_min_depth":self.opposite_min_depth,"max_tip_age_seconds":self.max_tip_age_seconds})
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FundingRequest {
    chain: String,
    context_json: String,
    actor: String,
    binding: Value,
    policy: FundingPolicy,
}
struct ExpectedInput {
    index: usize,
    amount: u64,
    script: ScriptBuf,
}

#[wasm_bindgen]
pub struct BrowserSignetFundingIsolationReview {
    chain: ChainKind,
    binding: Value,
    policy: FundingPolicy,
    expected: BTreeMap<OutPoint, ExpectedInput>,
    proofs: BTreeMap<OutPoint, Evidence>,
    tips: Option<Tips>,
    request_id: String,
    created: u64,
    checked: u64,
}
#[wasm_bindgen]
impl BrowserSignetFundingIsolationReview {
    #[wasm_bindgen(constructor)]
    pub fn new(request_json: &str, now_utc: &str) -> Result<Self, JsValue> {
        let raw =
            purity_wire::parse_local_strict(request_json.as_bytes()).map_err(|_| invalid())?;
        let request: FundingRequest = serde_json::from_value(raw.clone()).map_err(|_| invalid())?;
        let now = integer(now_utc)?;
        if request.binding["type"] != "frozen" || !request.policy.valid() {
            return Err(invalid());
        }
        let bound = signet_contract::bind(
            &request.chain,
            &request.context_json,
            &request.actor,
            &request.binding.to_string(),
            now_utc,
        )?;
        if bound.funding_wtxid.is_none() {
            return Err(invalid());
        }
        let funding = purity_wire::parse_local_strict(
            request.binding["request_json"]
                .as_str()
                .ok_or_else(invalid)?
                .as_bytes(),
        )
        .map_err(|_| invalid())?;
        let inputs = funding["inputs"].as_array().ok_or_else(invalid)?;
        if inputs.is_empty() || inputs.len() > 32 {
            return Err(invalid());
        }
        let mut expected = BTreeMap::new();
        for (index, input) in inputs.iter().enumerate() {
            let point = point(
                input["txid"].as_str().ok_or_else(invalid)?,
                input["vout"].as_str().ok_or_else(invalid)?,
            )
            .ok_or_else(invalid)?;
            let item = ExpectedInput {
                index,
                amount: value_uint(&input["amount"]).ok_or_else(invalid)?,
                script: ScriptBuf::from_bytes(
                    hex::decode(input["script_pubkey"].as_str().ok_or_else(invalid)?)
                        .map_err(|_| invalid())?,
                ),
            };
            if point.is_null() || expected.insert(point, item).is_some() {
                return Err(invalid());
            }
        }
        let request_id = purity_wire::digest(
            "Purity/SignetFundingIsolation/v1",
            &json!({"request":raw,"created_at_utc":now_utc}),
        )
        .map_err(|_| invalid())?;
        Ok(Self {
            chain: chain(&request.chain).ok_or_else(invalid)?,
            binding: bound.summary,
            policy: request.policy,
            expected,
            proofs: BTreeMap::new(),
            tips: None,
            request_id,
            created: now,
            checked: now,
        })
    }
    pub fn request_id(&self) -> String {
        self.request_id.clone()
    }
    pub fn add_input(
        &mut self,
        proof: Option<BrowserSignetInputIsolation>,
        now_utc: &str,
    ) -> Result<(), JsValue> {
        let now = integer(now_utc)?;
        let mut proof = proof.ok_or_else(invalid)?;
        if !proof.evidence.current(now) {
            return Err(invalid());
        }
        proof.evidence.checked = now;
        self.accept(&proof.evidence, now).ok_or_else(invalid)
    }
    pub fn finish(&mut self, now_utc: &str) -> Result<String, JsValue> {
        self.complete(integer(now_utc)?)
            .map(|v| v.to_string())
            .ok_or_else(invalid)
    }
}

impl BrowserSignetFundingIsolationReview {
    fn expiry(&self, proof: &Evidence, now: u64) -> Option<u64> {
        if !proof.current(now)
            || proof.chain != self.chain
            || proof.opposite == self.chain
            || proof.intended_depth < uint(&self.policy.intended_min_depth)?
            || proof.opposite_depth < uint(&self.policy.opposite_min_depth)?
            || proof
                .tips
                .intended
                .height
                .checked_sub(proof.creation)?
                .checked_add(1)?
                < uint(&self.policy.min_input_depth)?
        {
            return None;
        }
        let age = uint(&self.policy.max_tip_age_seconds)?;
        let expires = proof
            .expires
            .min(proof.tips.intended.mtp.checked_add(age)?)
            .min(proof.tips.opposite.mtp.checked_add(age)?);
        (now <= expires).then_some(expires)
    }
    fn accept(&mut self, proof: &Evidence, now: u64) -> Option<()> {
        let expected = self.expected.get(&proof.point)?;
        if now < self.checked
            || proof.amount != expected.amount
            || proof.script != expected.script
            || self.proofs.contains_key(&proof.point)
            || self.tips.as_ref().is_some_and(|tip| *tip != proof.tips)
        {
            return None;
        }
        self.expiry(proof, now)?;
        self.tips = Some(proof.tips.clone());
        self.proofs.insert(proof.point, proof.clone());
        self.checked = now;
        Some(())
    }
    pub(super) fn complete(&mut self, now: u64) -> Option<Value> {
        if now < self.checked || self.proofs.len() != self.expected.len() {
            return None;
        }
        let mut expires = u64::MAX;
        let mut inputs = Vec::new();
        for (point, input) in &self.expected {
            let proof = self.proofs.get(point)?;
            expires = expires.min(self.expiry(proof, now)?);
            inputs.push((
                input.index,
                json!({"input_index":input.index.to_string(),"isolation":proof.value(now)}),
            ));
        }
        inputs.sort_by_key(|(index, _)| *index);
        let out = read_only(
            json!({"format":"purity-signet-funding-isolation-review-v1","network":network::name(),"request_id":self.request_id,"binding":self.binding,"policy":self.policy.value(),"input_count":inputs.len().to_string(),"inputs":inputs.into_iter().map(|(_, v)| v).collect::<Vec<_>>(),"tips":self.tips.as_ref()?.value(),"created_at_utc":self.created.to_string(),"checked_at_utc":now.to_string(),"expires_at_utc":expires.to_string(),"funding_confirmed":false}),
        );
        self.checked = now;
        Some(out)
    }
}

#[cfg(test)]
pub(super) fn isolated_settlement_test_model(
    case: usize,
    max_age: &str,
) -> BrowserSignetFundingIsolationReview {
    let mut request = tests::request(case);
    request["policy"]["max_tip_age_seconds"] = json!(max_age);
    let mut review = tests::model_review(&request);
    let funding: Value =
        serde_json::from_str(request["binding"]["request_json"].as_str().unwrap()).unwrap();
    for i in 0..funding["inputs"].as_array().unwrap().len() {
        review
            .add_input(Some(tests::input_model(&request, i, 0xa1)), "1792404000")
            .unwrap();
    }
    review
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: u64 = 1_792_404_000;

    fn vectors() -> Value {
        serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap()
    }
    pub(super) fn request(case: usize) -> Value {
        let v = vectors();
        let c = &v["cases"][case];
        json!({"chain":c["chain"],"context_json":v["context"].to_string(),"actor":c["actor"],"binding":c["frozen"],"policy":{"min_input_depth":"3","intended_min_depth":"100","opposite_min_depth":"6","max_tip_age_seconds":"300"}})
    }
    pub(super) fn input_model(
        r: &Value,
        index: usize,
        tip_marker: u8,
    ) -> BrowserSignetInputIsolation {
        let funding: Value =
            serde_json::from_str(r["binding"]["request_json"].as_str().unwrap()).unwrap();
        let input = &funding["inputs"][index];
        let hash = |marker| BlockHash::from_str(&hex::encode([marker; 32])).unwrap();
        let tip = |marker| Tip {
            hash: hash(marker),
            height: 327130,
            work: Work::from_be_bytes([1; 32]),
            mtp: NOW - 100,
        };
        let tips = Tips {
            intended: tip(tip_marker),
            opposite: tip(0xb2),
        };
        let other = if r["chain"] == "purity" {
            "bitcoin"
        } else {
            "purity"
        };
        let proof = json!({"format":"purity-signet-input-isolation-v1","network":"signet","intended_chain":r["chain"],"opposite_chain":other,"intended_tip":tips.intended.hash.to_string(),"opposite_tip":tips.opposite.hash.to_string(),"root_height":"327023","intended_root_block":hash(0xc1).to_string(),"opposite_root_block":hash(0xc2).to_string(),"root_txid":hex::encode([0xd1;32]),"opposite_coinbase_txid":hex::encode([0xd2;32]),"outpoint_txid":input["txid"],"outpoint_vout":input["vout"],"creation_height":"327123","creation_block":hash(0xe1).to_string(),"amount_sat":input["amount"],"script_pubkey":input["script_pubkey"],"utxo_status":"unknown","mempool_status":"unknown","funds_authorized":false});
        let policy = ProofPolicy {
            intended_min_depth: "100".into(),
            opposite_min_depth: "6".into(),
            intended_max_age_seconds: "300".into(),
            opposite_max_age_seconds: "200".into(),
        };
        BrowserSignetInputIsolation {
            evidence: Evidence::from_verified(proof, policy, tips, NOW - 1, NOW).unwrap(),
        }
    }
    pub(super) fn model_review(r: &Value) -> BrowserSignetFundingIsolationReview {
        BrowserSignetFundingIsolationReview::new(&r.to_string(), &NOW.to_string()).unwrap()
    }
    #[test]
    fn preverified_isolation_models_keep_identity_deadline_and_readonly_fields() {
        for case in [0, 1] {
            let r = request(case);
            let mut proof = input_model(&r, 0, 0xa1);
            let first: Value =
                serde_json::from_str(&proof.finish(&NOW.to_string()).unwrap()).unwrap();
            let body = json!({"proof":first["proof"],"policy":first["policy"],"tips":first["tips"],"observed_at_utc":first["observed_at_utc"],"expires_at_utc":first["expires_at_utc"]});
            assert_eq!(
                first["request_id"],
                purity_wire::digest("Purity/SignetInputIsolation/v1", &body).unwrap()
            );
            let second: Value =
                serde_json::from_str(&proof.finish(&(NOW + 1).to_string()).unwrap()).unwrap();
            assert_eq!(first["request_id"], second["request_id"]);
            assert_eq!(first["expires_at_utc"], (NOW + 100).to_string());
            assert_eq!(second["observed_at_utc"], (NOW - 1).to_string());
            assert!(!proof.evidence.current(NOW));
            assert!(proof.evidence.current(NOW + 100));
            assert!(!proof.evidence.current(NOW + 101));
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
                assert_eq!(second[name], false);
            }
        }
    }
    #[test]
    fn new_native_isolation_rejects_unknown_summary_fields_and_overflowed_expiry() {
        let p = input_model(&request(0), 0, 0xa1).evidence;
        let policy = || ProofPolicy {
            intended_min_depth: "100".into(),
            opposite_min_depth: "6".into(),
            intended_max_age_seconds: "300".into(),
            opposite_max_age_seconds: "200".into(),
        };
        let mut raw = p.proof.clone();
        raw["secret_hex"] = json!("unexpected Native extension");
        assert!(Evidence::from_verified(raw, policy(), p.tips.clone(), NOW - 1, NOW).is_none());
        let mut overflow = policy();
        overflow.intended_max_age_seconds = u64::MAX.to_string();
        assert!(
            Evidence::from_verified(p.proof.clone(), overflow, p.tips.clone(), NOW - 1, NOW)
                .is_none()
        );
        assert!(
            Evidence::from_verified(p.proof.clone(), policy(), p.tips.clone(), NOW + 1, NOW)
                .is_none()
        );
    }
    #[test]
    fn actual_funding_signatures_bind_complete_preverified_input_models_without_chain_credit() {
        for case in [0, 1] {
            let r = request(case);
            let mut review = model_review(&r);
            let proof = input_model(&r, 0, 0xa1);
            assert!(review.complete(NOW).is_none());
            review.add_input(Some(proof), &NOW.to_string()).unwrap();
            let out: Value =
                serde_json::from_str(&review.finish(&NOW.to_string()).unwrap()).unwrap();
            assert_eq!(out["binding"]["leg"], vectors()["cases"][case]["leg"]);
            assert_eq!(out["binding"]["binding_type"], "frozen");
            assert_eq!(out["input_count"], "1");
            assert_eq!(out["funding_confirmed"], false);
            assert_eq!(
                out["inputs"][0]["isolation"]["proof"]["outpoint_txid"],
                "42".repeat(32)
            );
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
                assert_eq!(out[name], false);
            }
            for name in [
                "signed_tx_hex",
                "request_json",
                "context_json",
                "secret_hex",
                "seed_hex",
                "preimage",
            ] {
                assert!(!out.to_string().contains(name));
            }
        }
    }
    #[test]
    fn transferring_a_native_input_stores_a_monotonic_checked_time() {
        let r = request(0);
        let mut review = model_review(&r);
        let proof = input_model(&r, 0, 0xa1);
        let point = proof.evidence.point;
        review
            .add_input(Some(proof), &(NOW + 1).to_string())
            .unwrap();
        assert_eq!(review.proofs[&point].checked, NOW + 1);
        assert!(review.complete(NOW).is_none());
    }
    #[test]
    fn funding_input_rejections_are_atomic_and_do_not_replace_accepted_proofs() {
        let r = request(0);
        let original = input_model(&r, 0, 0xa1).evidence;
        let mut review = model_review(&r);
        for mode in 0..6 {
            let mut p = original.clone();
            match mode {
                0 => p.amount += 1,
                1 => p.script = ScriptBuf::new(),
                2 => p.point.vout += 1,
                3 => p.chain = p.opposite,
                4 => p.intended_depth = 99,
                _ => p.opposite_depth = 5,
            };
            assert!(review.accept(&p, NOW).is_none());
            assert!(review.proofs.is_empty());
            assert!(review.tips.is_none());
            assert_eq!(review.checked, NOW);
        }
        assert!(review.accept(&original, NOW).is_some());
        assert!(review.accept(&original, NOW + 1).is_none());
        assert_eq!(review.proofs.len(), 1);
        assert_eq!(review.checked, NOW);
        assert!(review.complete(NOW + 101).is_none());
        assert!(review.complete(NOW + 1).is_some());
        assert!(review.complete(NOW).is_none());
    }
    #[test]
    fn two_actual_signed_inputs_require_exact_coverage_and_one_dual_tip_view() {
        let mut r = request(0);
        let mut funding: Value =
            serde_json::from_str(r["binding"]["request_json"].as_str().unwrap()).unwrap();
        let mut input = funding["inputs"][0].clone();
        input["txid"] = json!("43".repeat(32));
        funding["inputs"].as_array_mut().unwrap().push(input);
        let context = r["context_json"].as_str().unwrap();
        let chain = r["chain"].as_str().unwrap();
        let key = r["binding"]["wallet_pubkey"].as_str().unwrap();
        let template: Value = serde_json::from_str(
            &crate::transactions::build_signet_funding_template(
                chain,
                context,
                &funding.to_string(),
                key,
            )
            .unwrap(),
        )
        .unwrap();
        let signed: Value = serde_json::from_str(
            &crate::transactions::sign_signet_funding_template(
                vec![7; 32],
                chain,
                context,
                &funding.to_string(),
                template["unsigned_tx_hex"].as_str().unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
        r["binding"]["request_json"] = json!(funding.to_string());
        r["binding"]["signed_tx_hex"] = signed["signed_tx_hex"].clone();
        let mut review = model_review(&r);
        let a = input_model(&r, 0, 0xa1).evidence;
        let b = input_model(&r, 1, 0xa1).evidence;
        let alternate = input_model(&r, 0, 0xa2).evidence;
        assert!(review.accept(&b, NOW).is_some());
        assert!(review.complete(NOW).is_none());
        assert!(review.accept(&alternate, NOW).is_none());
        assert_eq!(review.proofs.len(), 1);
        assert!(review.accept(&a, NOW).is_some());
        let out = review.complete(NOW + 1).unwrap();
        assert_eq!(out["input_count"], "2");
        assert_eq!(out["inputs"][0]["input_index"], "0");
        assert_eq!(out["inputs"][1]["input_index"], "1");
        assert_eq!(out["expires_at_utc"], (NOW + 100).to_string());
    }
    #[test]
    fn funding_policy_age_and_depth_cannot_be_renewed_by_a_late_completion() {
        let mut r = request(0);
        r["policy"]["max_tip_age_seconds"] = json!("101");
        let p = input_model(&r, 0, 0xa1).evidence;
        let mut review = model_review(&r);
        assert!(review.accept(&p, NOW + 2).is_none());
        assert!(review.accept(&p, NOW).is_some());
        assert!(review.complete(NOW + 2).is_none());
        let out = review.complete(NOW + 1).unwrap();
        assert_eq!(out["expires_at_utc"], (NOW + 1).to_string());
        assert_eq!(
            out["inputs"][0]["isolation"]["observed_at_utc"],
            (NOW - 1).to_string()
        );
    }
}
