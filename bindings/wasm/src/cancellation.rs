use crate::{
    chain::{bytes, electrum_path},
    electrum::IndexedTransactionReport,
    funding::validate_frozen_browser_funding,
    funding_fees::finalize_browser_funding_fee,
    recovery_authorization::{fields, number},
    settlement::LegHistory,
    swap::integer,
    transactions::{decode, Context},
};
use purity_chain_backends::RegtestHeaderPath;
use purity_swap::{
    evaluate_cancellation, CancellationEvidence, CancellationPolicy, SettlementChainRisk,
};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser confirmed funding cancellation review")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    context_json: String,
    local_author_pubkey: String,
    frozen_request_json: String,
    frozen_at_utc: String,
    candidate: Value,
    signatures: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexedInclusion {
    height: String,
    report: IndexedTransactionReport,
}

#[wasm_bindgen]
pub struct BrowserCancellationReview {
    summary: Value,
    request_json: String,
    journal_source: Option<crate::cancellation_source::BoundSource>,
    context_json: String,
    evidence: CancellationEvidence,
    policy: CancellationPolicy,
    path: RegtestHeaderPath,
    checked: u64,
    expires: u64,
    max_age: u64,
    profile_json: String,
    recent_reorg_depth: u32,
}

#[wasm_bindgen]
impl BrowserCancellationReview {
    #[wasm_bindgen(constructor)]
    pub fn new(
        request_json: &str,
        profile_json: &str,
        evidence_json: &str,
        inclusion_json: &str,
        policy_json: &str,
        now_utc: &str,
    ) -> Result<BrowserCancellationReview, JsValue> {
        let request: Request = decode(request_json)?;
        if inclusion_json.len() > 802_048 {
            return Err(invalid());
        }
        let declared: Value = decode(policy_json)?;
        fields(
            &declared,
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
        let max_age = number(&chain["max_age"])?;
        if !(1..=30).contains(&max_age) || request.candidate["parameters"]["kind"] != "CANCEL" {
            return Err(invalid());
        }
        let binding: Value = decode(&validate_frozen_browser_funding(
            &request.context_json,
            &request.frozen_request_json,
            &request.local_author_pubkey,
            &request.frozen_at_utc,
        )?)?;
        let candidate: Value = decode(&finalize_browser_funding_fee(
            &request.context_json,
            &request.frozen_request_json,
            &request.local_author_pubkey,
            &request.frozen_at_utc,
            &request.candidate["parameters"].to_string(),
            request.candidate["unsigned_tx_hex"]
                .as_str()
                .ok_or_else(invalid)?,
            &request.signatures.to_string(),
        )?)?;
        if candidate != request.candidate {
            return Err(invalid());
        }
        let (profile, path) =
            electrum_path(profile_json, evidence_json, now_utc, &max_age.to_string())?;
        if candidate["chain_profile"] != profile.id() {
            return Err(invalid());
        }
        let inclusion: IndexedInclusion =
            serde_json::from_str(inclusion_json).map_err(|_| invalid())?;
        let transaction = inclusion.report.confirm(
            &path,
            candidate["txid"].as_str().ok_or_else(invalid)?,
            &inclusion.height,
        )?;
        if candidate["wtxid"] != transaction.transaction.compute_wtxid().to_string() {
            return Err(invalid());
        }
        let work = path
            .accumulated_work_from(transaction.height)
            .ok_or_else(invalid)?;
        let confirmed =
            transaction.transaction_description(path.tip_observation(), work.to_be_bytes());
        let now = integer(now_utc)?;
        let uncertainty = number(&declared["clock_uncertainty_seconds"])?;
        let lower = now.checked_sub(uncertainty).ok_or_else(invalid)?;
        let upper = now.checked_add(uncertainty).ok_or_else(invalid)?;
        let risk = CancellationPolicy {
            chain: SettlementChainRisk {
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
        let original = crate::transactions::transaction(
            binding["signed_tx_hex"].as_str().ok_or_else(invalid)?,
        )?;
        let decode32 = |raw: &str| -> Result<[u8; 32], JsValue> {
            bytes(raw, 32)?.try_into().map_err(|_| invalid())
        };
        let tip = path.tip_observation();
        let evidence = CancellationEvidence {
            profile: decode32(profile.id())?,
            tip: decode32(&tip.tip_hash)?,
            original_txid: decode32(&original.compute_txid().to_string())?,
            cancel_txid: decode32(confirmed["txid"].as_str().ok_or_else(invalid)?)?,
            cancel_block: decode32(confirmed["block_hash"].as_str().ok_or_else(invalid)?)?,
            conflicting_inputs: original.input.iter().map(|i| i.previous_output).collect(),
            confirmations: number(&confirmed["confirmations"])?
                .try_into()
                .map_err(|_| invalid())?,
            chainwork_delta: decode32(confirmed["chainwork_delta"].as_str().ok_or_else(invalid)?)?,
            recent_reorg_depth: number(&declared["recent_reorg_depth"])?
                .try_into()
                .map_err(|_| invalid())?,
            observed_utc: tip.observed_at_utc,
        };
        evaluate_cancellation(&risk, &evidence, lower, upper).map_err(|_| invalid())?;
        let expires = tip
            .observed_at_utc
            .checked_add(max_age)
            .ok_or_else(invalid)?
            .min(now.checked_add(max_age).ok_or_else(invalid)?);
        let context: Context = decode(&request.context_json)?;
        let summary = json!({"format":"purity-browser-cancellation-review-v1",
            "context_id":purity_wire::digest("Purity/BrowserCancellationContext/v1", &serde_json::to_value(&context).map_err(|_| invalid())?).map_err(|_| invalid())?,
            "source_digest":purity_wire::digest("Purity/BrowserCancellationSource/v1", &decode::<Value>(request_json)?).map_err(|_| invalid())?,
            "trade_id":binding["trade_id"],"agreement_id":binding["agreement_id"],"accept_event_id":context.agreement()?.accept_event_id(),
            "local_author_pubkey":request.local_author_pubkey,"leg":binding["leg"],"profile":profile.id(),
            "original_txid":original.compute_txid().to_string(),"cancel_txid":confirmed["txid"],"cancel_wtxid":candidate["wtxid"],
            "cancel_block":confirmed["block_hash"],"cancel_height":confirmed["height"],
            "tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),"tip_chainwork":tip.chainwork,
            "conflicting_inputs":evidence.conflicting_inputs.iter().map(|p|json!({"txid":p.txid.to_string(),"vout":p.vout.to_string()})).collect::<Vec<_>>(),
            "confirmations":evidence.confirmations.to_string(),"chainwork_delta":confirmed["chainwork_delta"],
            "policy":declared,"checked_at_utc":now.to_string(),"expires_at_utc":expires.to_string(),
            "utc_lower":lower.to_string(),"utc_upper":upper.to_string(),"observed_at_utc":tip.observed_at_utc.to_string(),
            "decision":"passes_declared_cancellation_assumptions",
            "reorg_history":"caller_must_verify",
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
            "recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
        Ok(Self {
            summary,
            request_json: request_json.to_owned(),
            journal_source: None,
            context_json: request.context_json,
            policy: risk,
            path,
            checked: now,
            expires,
            max_age,
            profile_json: profile_json.to_owned(),
            recent_reorg_depth: evidence.recent_reorg_depth,
            evidence,
        })
    }

    pub fn verify_recorded_history(
        &mut self,
        history_json: &str,
        proofs_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        self.summary(now_utc)?;
        if history_json.len() > 262_144 || proofs_json.len() > 16_002_048 {
            return Err(invalid());
        }
        let raw =
            purity_wire::parse_local_strict(history_json.as_bytes()).map_err(|_| invalid())?;
        if raw.get("prior_tip").is_none() {
            return Err(invalid());
        }
        let history: LegHistory = serde_json::from_value(raw.clone()).map_err(|_| invalid())?;
        let digest = purity_wire::digest(
            "Purity/BrowserCancellationRecordedHistory/v1",
            &json!({"context_id":self.summary["context_id"],"source_digest":self.summary["source_digest"],"history":raw}),
        ).map_err(|_| invalid())?;
        if self
            .summary
            .get("recorded_history_digest")
            .is_some_and(|old| old != &json!(digest))
        {
            return Err(invalid());
        }
        let proofs: Vec<Value> = serde_json::from_str(proofs_json).map_err(|_| invalid())?;
        let floor = history.verify_indexed(
            &proofs,
            &self.path,
            &self.profile_json,
            &json!({"txid":self.summary["cancel_txid"],"block_hash":self.summary["cancel_block"],"height":self.summary["cancel_height"]}),
            self.recent_reorg_depth,
            integer(now_utc)?,
        )?;
        self.summary["recorded_history_digest"] = json!(digest);
        self.summary["verified_reorg_floor"] = json!(floor.to_string());
        self.summary["unanchored_spend_count"] = json!(history.unanchored_spend_count);
        self.summary["history_scope"] = json!("supplied_records_only");
        self.summary["reorg_history"] = json!("verified_supplied_recorded_paths");
        self.summary(now_utc)
    }

    pub fn inventory_resolution_request(
        &self,
        ledger_json: &str,
        binding_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        if let Some(source) = &self.journal_source {
            source.check_binding(&decode(binding_json)?, integer(now_utc)?)?;
        }
        let review = self.inventory_review(now_utc)?;
        crate::inventory_resolution::request(
            &self.context_json,
            &review,
            ledger_json,
            binding_json,
            integer(now_utc)?,
        )
    }

    pub fn prepare_inventory_resolution(
        &self,
        ledger_json: &str,
        record_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        if let Some(source) = &self.journal_source {
            let record: Value = decode(record_json)?;
            source.check_binding(&record["body"]["binding"], integer(now_utc)?)?;
        }
        let review = self.inventory_review(now_utc)?;
        crate::inventory_resolution::prepare(
            &self.context_json,
            &review,
            ledger_json,
            record_json,
            integer(now_utc)?,
        )
    }

    pub fn verify_journal_source(
        &mut self,
        snapshot_json: &str,
        source_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        self.inventory_review(now_utc)?;
        let bound = crate::cancellation_source::bind(
            snapshot_json,
            source_json,
            &self.request_json,
            &self.summary,
            integer(now_utc)?,
        )?;
        if self
            .journal_source
            .as_ref()
            .is_some_and(|old| old.summary != bound.summary)
        {
            return Err(invalid());
        }
        let result = bound.summary.to_string();
        self.journal_source = Some(bound);
        Ok(result)
    }

    pub fn summary(&self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        if now < self.checked
            || now > self.expires
            || !self.path.tip_observation().is_fresh(now, self.max_age)
        {
            return Err(invalid());
        }
        Ok(self.summary.to_string())
    }
}

impl BrowserCancellationReview {
    fn inventory_review(&self, now_utc: &str) -> Result<Value, JsValue> {
        let mut review: Value = decode(&self.summary(now_utc)?)?;
        if review["reorg_history"] != "verified_supplied_recorded_paths" {
            return Err(invalid());
        }
        let now = integer(now_utc)?;
        let uncertainty = number(&review["policy"]["clock_uncertainty_seconds"])?;
        let lower = now.checked_sub(uncertainty).ok_or_else(invalid)?;
        let upper = now.checked_add(uncertainty).ok_or_else(invalid)?;
        evaluate_cancellation(&self.policy, &self.evidence, lower, upper).map_err(|_| invalid())?;
        if let Some(source) = &self.journal_source {
            if now > source.expires {
                return Err(invalid());
            }
            review["expires_at_utc"] = json!(self.expires.min(source.expires).to_string());
        }
        review["checked_at_utc"] = json!(now.to_string());
        review["utc_lower"] = json!(lower.to_string());
        review["utc_upper"] = json!(upper.to_string());
        Ok(review)
    }
}
