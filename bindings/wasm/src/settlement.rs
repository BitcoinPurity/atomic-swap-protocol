use crate::{
    chain::electrum_path,
    recovery_contract::observe_electrum_recovery_contract,
    recovery_keys::browser_recovery_key_commitment,
    swap::integer,
    transactions::{decode, Context},
};
use purity_chain_backends::RegtestHeaderPath;
use purity_swap::{
    evaluate_settlement, SettlementChainEvidence, SettlementChainRisk, SettlementOutcome,
    SettlementPolicy,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser confirmed settlement review")
}

fn uint(value: &Value) -> Result<u64, JsValue> {
    purity_wire::uint(value).map_err(|_| invalid())
}

fn hash(value: &Value) -> Result<[u8; 32], JsValue> {
    let raw = value.as_str().ok_or_else(invalid)?;
    if raw.len() != 64
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    hex::decode(raw)
        .map_err(|_| invalid())?
        .try_into()
        .map_err(|_| invalid())
}

fn context_id(context: &Context) -> Result<String, JsValue> {
    purity_wire::digest(
        "Purity/BrowserSettlementContext/v1",
        &serde_json::to_value(context).map_err(|_| invalid())?,
    )
    .map_err(|_| invalid())
}

#[wasm_bindgen]
pub struct BrowserSettlementLeg {
    context_id: String,
    actor: String,
    name: String,
    observation: Value,
    evidence: SettlementChainEvidence,
    checked: u64,
    expires: u64,
    spend_mtp: Option<u64>,
    path: RegtestHeaderPath,
    profile_json: String,
}

#[wasm_bindgen]
pub fn create_browser_electrum_settlement_leg(
    context: &str,
    actor: &str,
    binding: &str,
    proof: &str,
    now_utc: &str,
) -> Result<BrowserSettlementLeg, JsValue> {
    let (mut observation, path, profile_json, spend_mtp) =
        observe_electrum_recovery_contract(context, actor, binding, proof, now_utc)?;
    let height = uint(&observation["spend"]["height"])?;
    let work = path
        .accumulated_work_from(height)
        .ok_or_else(invalid)?
        .to_be_bytes();
    let decoded: Context = decode(context)?;
    let spend = &observation["spend"];
    if observation["status"] != "confirmed_spent"
        || spend["agreed_payment"] != true
        || !matches!(spend["branch"].as_str(), Some("redeem" | "refund"))
        || uint(&observation["funding"]["confirmations"])? == 0
    {
        return Err(invalid());
    }
    let evidence = SettlementChainEvidence {
        profile: hash(&observation["profile"])?,
        tip: hash(&observation["tip_hash"])?,
        funding_txid: hash(&observation["outpoint_txid"])?,
        funding_vout: uint(&observation["outpoint_vout"])?
            .try_into()
            .map_err(|_| invalid())?,
        spending_txid: hash(&spend["txid"])?,
        spending_block: hash(&spend["block_hash"])?,
        refund: spend["branch"] == "refund",
        confirmations: uint(&spend["confirmations"])?
            .try_into()
            .map_err(|_| invalid())?,
        chainwork_delta: work,
        // The review separately supplies explicit application reorg-history declarations.
        recent_reorg_depth: 0,
        observed_utc: uint(&observation["observed_at_utc"])?,
    };
    observation["spend"]["chainwork_delta"] = json!(hex::encode(work));
    Ok(BrowserSettlementLeg {
        context_id: context_id(&decoded)?,
        actor: actor.into(),
        name: observation["leg"].as_str().ok_or_else(invalid)?.into(),
        checked: integer(now_utc)?,
        expires: uint(&observation["expires_at_utc"])?,
        observation,
        evidence,
        spend_mtp,
        path,
        profile_json,
    })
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
    fn risk(&self) -> Result<SettlementChainRisk, JsValue> {
        Ok(SettlementChainRisk {
            min_confirmations: integer(&self.min_confirmations)?
                .try_into()
                .map_err(|_| invalid())?,
            min_chainwork_delta: integer(&self.min_chainwork_delta)?.into(),
            max_recent_reorg_depth: integer(&self.max_recent_reorg_depth)?
                .try_into()
                .map_err(|_| invalid())?,
            max_age: integer(&self.max_age)?,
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
struct Request {
    policy: Policy,
    first_recent_reorg_depth: String,
    second_recent_reorg_depth: String,
    utc_lower: String,
    utc_upper: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryTip {
    tip_hash: String,
    tip_height: String,
    tip_chainwork: String,
    observed_at_utc: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Anchor {
    spending_txid: String,
    spending_block: String,
    spending_height: String,
    tip: HistoryTip,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LegHistory {
    anchors: Vec<Anchor>,
    prior_tip: Option<HistoryTip>,
    #[serde(default)]
    prior_tips: Vec<HistoryTip>,
    prior_reorg_depth: String,
    observation_fault: bool,
    pub(crate) unanchored_spend_count: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryPair {
    first: LegHistory,
    second: LegHistory,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexedProofPair {
    first: Vec<Value>,
    second: Vec<Value>,
}

impl LegHistory {
    pub(crate) fn verify_indexed(
        &self,
        proofs: &[Value],
        current: &RegtestHeaderPath,
        profile: &str,
        spend: &Value,
        recent_reorg_depth: u32,
        now: u64,
    ) -> Result<u32, JsValue> {
        if self.anchors.len() > 256
            || self.prior_tips.len() > 256
            || !(1..=5).contains(&proofs.len())
        {
            return Err(invalid());
        }
        let tip = current.tip_observation();
        let mut paths = Vec::with_capacity(proofs.len());
        for proof in proofs {
            let (_, candidate) = electrum_path(
                profile,
                &proof.to_string(),
                &tip.observed_at_utc.to_string(),
                "1",
            )?;
            if !tip.same_chain_state(candidate.tip_observation())
                || candidate.tip_observation().observed_at_utc != tip.observed_at_utc
            {
                return Err(invalid());
            }
            paths.push(candidate);
        }
        let mut anchors = BTreeSet::new();
        for anchor in &self.anchors {
            if spend["txid"].as_str() != Some(&anchor.spending_txid)
                || spend["block_hash"].as_str() != Some(&anchor.spending_block)
                || spend["height"].as_str() != Some(&anchor.spending_height)
                || integer(&anchor.spending_height)? > integer(&anchor.tip.tip_height)?
                || !anchors.insert((&anchor.tip.tip_hash, &anchor.tip.observed_at_utc))
            {
                return Err(invalid());
            }
        }
        let prior = self.prior_tip.iter().chain(&self.prior_tips);
        let mut identities = BTreeSet::new();
        for point in prior.clone() {
            if !identities.insert((&point.tip_hash, &point.observed_at_utc)) {
                return Err(invalid());
            }
        }
        for point in self.anchors.iter().map(|anchor| &anchor.tip).chain(prior) {
            let height = integer(&point.tip_height)?;
            let mut hashes = paths.iter().filter_map(|path| path.block_hash_at(height));
            if height > tip.height
                || integer(&point.observed_at_utc)? > now
                || point.tip_chainwork != format!("{:064x}", (height + 1) * 2)
                || hashes
                    .next()
                    .is_none_or(|hash| hash.to_string() != point.tip_hash)
                || hashes.any(|hash| hash.to_string() != point.tip_hash)
            {
                return Err(invalid());
            }
        }
        let unanchored =
            u32::try_from(integer(&self.unanchored_spend_count)?).map_err(|_| invalid())?;
        let floor = u32::try_from(integer(&self.prior_reorg_depth)?)
            .map_err(|_| invalid())?
            .max(u32::from(self.observation_fault || unanchored > 0));
        (floor <= recent_reorg_depth)
            .then_some(floor)
            .ok_or_else(invalid)
    }
}

#[wasm_bindgen]
pub struct BrowserSettlementReview {
    context_json: String,
    journal_source: Option<crate::cancellation_source::BoundSource>,
    summary: Value,
    policy: SettlementPolicy,
    first: SettlementChainEvidence,
    second: SettlementChainEvidence,
    lower: u64,
    upper: u64,
    expires: u64,
    first_spend_mtp: Option<u64>,
    second_spend_mtp: Option<u64>,
    first_path: RegtestHeaderPath,
    second_path: RegtestHeaderPath,
    first_profile: String,
    second_profile: String,
}

#[wasm_bindgen]
impl BrowserSettlementReview {
    #[wasm_bindgen(constructor)]
    pub fn new(
        context_json: &str,
        actor: &str,
        request_json: &str,
        first: &BrowserSettlementLeg,
        second: &BrowserSettlementLeg,
    ) -> Result<BrowserSettlementReview, JsValue> {
        let context: Context = decode(context_json)?;
        browser_recovery_key_commitment(context_json, actor)?;
        let agreement = context.agreement()?;
        let terms = agreement.validated();
        let id = context_id(&context)?;
        if first.context_id != id
            || second.context_id != id
            || first.actor != actor
            || second.actor != actor
            || first.name != "first"
            || second.name != "second"
        {
            return Err(invalid());
        }
        let request: Request = decode(request_json)?;
        let policy = SettlementPolicy {
            first: request.policy.first.risk()?,
            second: request.policy.second.risk()?,
            max_clock_uncertainty: integer(&request.policy.max_clock_uncertainty)?,
        };
        let lower = integer(&request.utc_lower)?;
        let upper = integer(&request.utc_upper)?;
        if upper < first.checked
            || upper < second.checked
            || policy.max_clock_uncertainty
                > uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])?
            || terms.first().amount > integer(&request.policy.max_first_amount)?
            || terms.second().amount > integer(&request.policy.max_second_amount)?
        {
            return Err(invalid());
        }
        for (leg, risk) in [
            (terms.first(), &policy.first),
            (terms.second(), &policy.second),
        ] {
            let signed = terms.terms()["risk"]["chains"]
                .as_array()
                .and_then(|chains| {
                    chains
                        .iter()
                        .find(|chain| chain["chain_profile"] == leg.chain_profile)
                })
                .ok_or_else(invalid)?;
            if u64::from(risk.min_confirmations) < uint(&signed["min_confirmations"])?
                || risk.min_chainwork_delta < uint(&signed["min_chainwork_delta"])?.into()
            {
                return Err(invalid());
            }
        }
        let mut first_evidence = first.evidence.clone();
        let mut second_evidence = second.evidence.clone();
        first_evidence.recent_reorg_depth = integer(&request.first_recent_reorg_depth)?
            .try_into()
            .map_err(|_| invalid())?;
        second_evidence.recent_reorg_depth = integer(&request.second_recent_reorg_depth)?
            .try_into()
            .map_err(|_| invalid())?;
        let reviewed =
            evaluate_settlement(&policy, &first_evidence, &second_evidence, lower, upper)
                .map_err(|_| invalid())?;
        let expires = first.expires.min(second.expires).min(
            first_evidence
                .observed_utc
                .checked_add(policy.first.max_age)
                .ok_or_else(invalid)?
                .min(
                    second_evidence
                        .observed_utc
                        .checked_add(policy.second.max_age)
                        .ok_or_else(invalid)?,
                ),
        );
        if upper > expires {
            return Err(invalid());
        }
        let raw: Value = decode(request_json)?;
        Ok(Self {
            context_json: serde_json::to_string(&context).map_err(|_| invalid())?,
            journal_source: None,
            summary: json!({"format":"purity-browser-settlement-review-v1","context_id":id,
                "trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"accept_event_id":agreement.accept_event_id(),
                "local_author_pubkey":actor,"outcome":match reviewed.outcome {SettlementOutcome::Redeemed=>"redeemed",SettlementOutcome::Refunded=>"refunded"},
                "first":first.observation,"second":second.observation,"policy":raw["policy"],
                "first_recent_reorg_depth":raw["first_recent_reorg_depth"],"second_recent_reorg_depth":raw["second_recent_reorg_depth"],
                "decision":"passes_declared_fixed_path_settlement_assumptions","reorg_history":"caller_must_verify",
                "expires_at_utc":expires.to_string(),"funds_authorized":false,"broadcast_authorized":false,
                "secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
            policy,
            first: first_evidence,
            second: second_evidence,
            lower,
            upper,
            expires,
            first_spend_mtp: first.spend_mtp,
            second_spend_mtp: second.spend_mtp,
            first_path: first.path.clone(),
            second_path: second.path.clone(),
            first_profile: first.profile_json.clone(),
            second_profile: second.profile_json.clone(),
        })
    }

    pub fn verify_recorded_history(
        &mut self,
        history_json: &str,
        proofs_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        self.finish(now_utc)?;
        if history_json.len() > 262_144 || proofs_json.len() > 16_002_048 {
            return Err(invalid());
        }
        let raw =
            purity_wire::parse_local_strict(history_json.as_bytes()).map_err(|_| invalid())?;
        if ["first", "second"]
            .iter()
            .any(|name| raw[name].get("prior_tip").is_none())
        {
            return Err(invalid());
        }
        let history: HistoryPair = serde_json::from_value(raw.clone()).map_err(|_| invalid())?;
        let digest = purity_wire::digest(
            "Purity/BrowserSettlementRecordedHistory/v1",
            &json!({
                "context_id":self.summary["context_id"],
                "local_author_pubkey":self.summary["local_author_pubkey"], "history":raw
            }),
        )
        .map_err(|_| invalid())?;
        if self
            .summary
            .get("recorded_history_digest")
            .is_some_and(|old| old != &json!(digest))
        {
            return Err(invalid());
        }
        let now = integer(now_utc)?;
        let proofs: IndexedProofPair = serde_json::from_str(proofs_json).map_err(|_| invalid())?;
        let first = history.first.verify_indexed(
            &proofs.first,
            &self.first_path,
            &self.first_profile,
            &self.summary["first"]["spend"],
            self.first.recent_reorg_depth,
            now,
        )?;
        let second = history.second.verify_indexed(
            &proofs.second,
            &self.second_path,
            &self.second_profile,
            &self.summary["second"]["spend"],
            self.second.recent_reorg_depth,
            now,
        )?;
        self.summary["recorded_history_digest"] = json!(digest);
        self.summary["first_verified_reorg_floor"] = json!(first.to_string());
        self.summary["second_verified_reorg_floor"] = json!(second.to_string());
        self.summary["first_unanchored_spend_count"] = json!(history.first.unanchored_spend_count);
        self.summary["second_unanchored_spend_count"] =
            json!(history.second.unanchored_spend_count);
        self.summary["history_scope"] = json!("supplied_records_only");
        self.summary["reorg_history"] = json!("verified_supplied_recorded_paths");
        self.finish(now_utc)
    }

    pub fn verify_journal_source(
        &mut self,
        snapshot_json: &str,
        source_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        let review = decode(&self.finish(now_utc)?)?;
        let bound = crate::settlement_source::bind(
            snapshot_json,
            source_json,
            &self.context_json,
            &review,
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

    pub fn prepare_receipt_body(&self, now_utc: &str) -> Result<String, JsValue> {
        let review: Value = decode(&self.finish(now_utc)?)?;
        let source = self.journal_source.as_ref().ok_or_else(invalid)?;
        if review["outcome"] != "redeemed"
            || review["reorg_history"] != "verified_supplied_recorded_paths"
            || self.first.refund
            || self.second.refund
        {
            return Err(invalid());
        }
        let context: Context = decode(&self.context_json)?;
        let agreement = context.agreement()?;
        let terms = agreement.validated();
        let value = terms.terms();
        let leg = |name: &str, spend_mtp: Option<u64>| -> Result<Value, JsValue> {
            let observation = &review[name];
            let spend = &observation["spend"];
            if spend["branch"] != "redeem" || spend["agreed_payment"] != true {
                return Err(invalid());
            }
            let mtp = spend_mtp.ok_or_else(invalid)?;
            Ok(
                json!({"funding_txid":observation["outpoint_txid"],"funding_vout":observation["outpoint_vout"],"redeem_txid":spend["txid"],"block_hash":spend["block_hash"],"block_height":spend["height"],"block_mtp":mtp.to_string()}),
            )
        };
        let first = leg("first", self.first_spend_mtp)?;
        let second = leg("second", self.second_spend_mtp)?;
        let (base, quote) = if terms.first().chain_profile == value["context"]["base_chain_profile"]
        {
            (terms.first().amount, terms.second().amount)
        } else {
            (terms.second().amount, terms.first().amount)
        };
        let mtp = uint(&first["block_mtp"])?.max(uint(&second["block_mtp"])?);
        let body = json!({"receipt_version":"1","trade_id":terms.trade_id(),"order_id":value["order_id"],"agreement_id":terms.agreement_id(),"maker_pubkey":value["maker_pubkey"],"taker_pubkey":value["taker_pubkey"],"context":value["context"],"base_amount":base.to_string(),"quote_amount":quote.to_string(),"price":context.order["payload"]["price"],"first":first,"second":second,"settled_time_mtp":mtp.to_string()});
        let receipt_id = purity_wire::digest("Purity/Receipt/v1", &body).map_err(|_| invalid())?;
        Ok(json!({"format":"purity-browser-current-receipt-proof-v1","receipt_body":body,"receipt_id":receipt_id,"network_context":context.order["network_context"],"local_author_pubkey":review["local_author_pubkey"],"journal_revision":source.summary["journal_revision"],"writer_epoch":source.summary["writer_epoch"],"state_digest":source.summary["state_digest"],"source_digest":source.summary["source_digest"],"first_tip":review["first"]["tip_hash"],"second_tip":review["second"]["tip_hash"],"checked_at_utc":review["checked_at_utc"],"expires_at_utc":review["expires_at_utc"],"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}).to_string())
    }

    fn wallet_receipt_request(
        &self,
        snapshot: &str,
        request: &str,
        now: &str,
    ) -> Result<Value, JsValue> {
        let req: Value = crate::local_receipt::parse(request)?;
        let event = &req["unsigned_event"];
        let issued = uint(&event["created_at"])?;
        let expires = uint(&event["expires_at"])?;
        let at = integer(now)?;
        let life = expires.checked_sub(issued).ok_or_else(invalid)?;
        if at < issued || at >= expires || at >= uint(&req["proof"]["expires_at_utc"])? {
            return Err(invalid());
        }
        let nonce = event["nonce"].as_str().ok_or_else(invalid)?;
        let make = |time: &str| -> Result<Value, JsValue> {
            let raw = match req["format"].as_str() {
                Some("purity-browser-local-receipt-request-v1") => {
                    self.local_receipt_proposal_request(snapshot, nonce, &life.to_string(), time)?
                }
                Some("purity-browser-public-receipt-signature-request-v1") => {
                    self.public_receipt_signature_request(snapshot, nonce, &life.to_string(), time)?
                }
                _ => return Err(invalid()),
            };
            crate::local_receipt::parse(&raw)
        };
        let expected = make(&issued.to_string())?;
        if expected != req || req.get("reused").is_some_and(|v| v != false) {
            return Err(invalid());
        }
        let current = make(now)?;
        for key in [
            "receipt_id",
            "receipt_body",
            "network_context",
            "local_author_pubkey",
            "journal_revision",
            "writer_epoch",
            "state_digest",
            "source_digest",
            "first_tip",
            "second_tip",
        ] {
            if current["proof"][key] != req["proof"][key] {
                return Err(invalid());
            }
        }
        Ok(req)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn prepare_wallet_receipt_event(
        &self,
        seed: &str,
        nonce: &str,
        private_material: &str,
        profiles: &str,
        snapshot: &str,
        request: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        let req = self.wallet_receipt_request(snapshot, request, now)?;
        let actor = req["proof"]["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?;
        let _key = crate::wallet_signer::receipt_identity(
            seed,
            nonce,
            private_material,
            profiles,
            &self.context_json,
            actor,
        )?;
        Ok(json!({"format":"purity-wallet-receipt-preflight-v1","request":req,
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
            "recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}).to_string())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sign_wallet_receipt_event(
        &self,
        seed: &str,
        nonce: &str,
        private_material: &str,
        profiles: &str,
        snapshot: &str,
        request: &str,
        now: &str,
        aux: &str,
    ) -> Result<String, JsValue> {
        let req = self.wallet_receipt_request(snapshot, request, now)?;
        let actor = req["proof"]["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?;
        let key = crate::wallet_signer::receipt_identity(
            seed,
            nonce,
            private_material,
            profiles,
            &self.context_json,
            actor,
        )?;
        let auxiliary = crate::wallet_signer::encoded(aux)?;
        let signed = purity_wire::sign(
            req["unsigned_event"].clone(),
            &key,
            &auxiliary,
            purity_wire::VerifyTime {
                now: integer(now)?,
                future_tolerance: 0,
            },
        )
        .map_err(|_| invalid())?;
        let raw = crate::local_receipt::canonical(signed.value())?;
        match req["format"].as_str() {
            Some("purity-browser-local-receipt-request-v1") => {
                self.verify_local_receipt_proposal(snapshot, request, &raw, now)?;
            }
            Some("purity-browser-public-receipt-signature-request-v1") => {
                self.verify_public_receipt_signature(snapshot, request, &raw, now)?;
            }
            _ => return Err(invalid()),
        }
        Ok(raw)
    }

    pub fn verify_receipt_pair(
        &self,
        first_json: &str,
        second_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        let mut proof: Value = decode(&self.prepare_receipt_body(now_utc)?)?;
        let time = purity_wire::VerifyTime {
            now: integer(now_utc)?,
            future_tolerance: 0,
        };
        let first = purity_wire::verify(first_json.as_bytes(), time).map_err(|_| invalid())?;
        let second = purity_wire::verify(second_json.as_bytes(), time).map_err(|_| invalid())?;
        let context: Value = decode(&self.context_json)?;
        let original_time = ["order", "take", "accept"]
            .iter()
            .map(|key| uint(&context[key]["created_at"]))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .max()
            .ok_or_else(invalid)?;
        let original = ["order", "take", "accept"]
            .iter()
            .map(|key| {
                purity_wire::verify(
                    context[key].to_string().as_bytes(),
                    purity_wire::VerifyTime {
                        now: original_time,
                        future_tolerance: 0,
                    },
                )
                .map_err(|_| invalid())
            })
            .collect::<Result<Vec<_>, _>>()?;
        purity_order_protocol::validate_receipt_pair(
            &original[0],
            &original[1],
            &original[2],
            &first,
            &second,
        )
        .map_err(|_| invalid())?;
        for event in [&first, &second] {
            if event.value()["payload"]["receipt_id"] != proof["receipt_id"]
                || event.value()["payload"]["receipt_body"] != proof["receipt_body"]
            {
                return Err(invalid());
            }
        }
        proof["format"] = json!("purity-browser-current-receipt-pair-v1");
        proof["maker_event_id"] =
            json!(if first.author() == proof["receipt_body"]["maker_pubkey"] {
                first.id()
            } else {
                second.id()
            });
        proof["taker_event_id"] =
            json!(if first.author() == proof["receipt_body"]["taker_pubkey"] {
                first.id()
            } else {
                second.id()
            });
        Ok(proof.to_string())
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
        let review: Value = decode(&self.finish(now_utc)?)?;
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
        let review: Value = decode(&self.finish(now_utc)?)?;
        crate::inventory_resolution::prepare(
            &self.context_json,
            &review,
            ledger_json,
            record_json,
            integer(now_utc)?,
        )
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        if now < self.upper || now > self.expires {
            return Err(invalid());
        }
        let lower = now
            .checked_sub(self.upper.checked_sub(self.lower).ok_or_else(invalid)?)
            .ok_or_else(invalid)?;
        evaluate_settlement(&self.policy, &self.first, &self.second, lower, now)
            .map_err(|_| invalid())?;
        let mut summary = self.summary.clone();
        if let Some(source) = &self.journal_source {
            if now > source.expires {
                return Err(invalid());
            }
            summary["expires_at_utc"] = json!(self.expires.min(source.expires).to_string());
        }
        summary["utc_lower"] = json!(lower.to_string());
        summary["utc_upper"] = json!(now.to_string());
        summary["checked_at_utc"] = json!(now.to_string());
        Ok(summary.to_string())
    }
}
