use crate::{
    chain::BrowserOutpointScan,
    funding::{validate_frozen_browser_funding, validate_frozen_browser_spend},
    mempool::validate_browser_mempool_preimage,
    risk::{chain_input, chainwork, notice_binding, LocalChainRisk},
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
    JsValue::from_str("invalid participant public-secret redeem plan")
}
fn local(raw: &str) -> Result<Value, JsValue> {
    purity_wire::parse_local_strict(raw.as_bytes()).map_err(|_| invalid())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Parameters {
    policy: LocalChainRisk,
    clock_uncertainty: String,
    allow_refund_race: bool,
    fee_sat: String,
    local_fee_cap: String,
    local_min_net_amount: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    chain_profile: String,
    tip_hash: String,
    tip_height: String,
    tip_chainwork: String,
    mtp: String,
    observed_at_utc: String,
    funding_txid: String,
    funding_vout: String,
    funding_block: String,
    funding_height: String,
    amount_sat: String,
    script_pubkey: String,
    confirmations: String,
    chainwork_delta: String,
    refund_locktime: String,
    declared_fee_budget: String,
}

#[derive(Clone, Copy)]
enum RedeemRole<'a> {
    Participant,
    Initiator(&'a Value),
}
impl RedeemRole<'_> {
    fn is_initiator(self) -> bool {
        matches!(self, Self::Initiator(_))
    }
    fn own(self) -> &'static str {
        if self.is_initiator() {
            "first"
        } else {
            "second"
        }
    }
    fn target(self) -> &'static str {
        if self.is_initiator() {
            "second"
        } else {
            "first"
        }
    }
}

fn knowledge(
    context: &str,
    request: &str,
    actor: &str,
    at: &str,
    raw: &str,
    role: RedeemRole<'_>,
) -> Result<Value, JsValue> {
    let input = local(raw)?;
    let checked = match input["format"].as_str() {
        Some("purity-browser-mempool-preimage-v1") => {
            validate_browser_mempool_preimage(context, request, actor, at, raw)?
        }
        Some("purity-browser-funding-spend-v1") => {
            validate_frozen_browser_spend(context, request, actor, at, raw)?
        }
        _ => return Err(invalid()),
    };
    let result = local(&checked)?;
    let leg = if result["format"] == "purity-browser-mempool-preimage-v1" {
        &result["leg"]
    } else {
        &result["funding_observation"]["leg"]
    };
    if *leg != role.own() || result["secret_hex"].as_str().is_none() {
        return Err(invalid());
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Owner {
    local_author_pubkey: String,
    frozen_at_utc: String,
}

fn plan_body(
    source: (&str, &str),
    owner: &Owner,
    known: &Value,
    parameters: &Value,
    target: &Value,
    now: &str,
    role: RedeemRole<'_>,
) -> Result<Value, JsValue> {
    let (context, request) = source;
    let actor = owner.local_author_pubkey.as_str();
    let at = owner.frozen_at_utc.as_str();
    let ctx: Context = decode(context)?;
    let agreement = ctx.agreement()?;
    let terms = agreement.validated();
    let party = if (terms.terms()["initiator_party"] == "maker") == role.is_initiator() {
        &terms.terms()["maker_pubkey"]
    } else {
        &terms.terms()["taker_pubkey"]
    };
    let frozen: Value = decode(&validate_frozen_browser_funding(
        context, request, actor, at,
    )?)?;
    let p: Parameters = serde_json::from_value(parameters.clone()).map_err(|_| invalid())?;
    let t: Target = serde_json::from_value(target.clone()).map_err(|_| invalid())?;
    let policy = p.policy.approved()?;
    let current = integer(now)?;
    let source_at = if known["format"] == "purity-browser-mempool-preimage-v1" {
        &known["observed_at_utc"]
    } else {
        &known["funding_observation"]["checked_at_utc"]
    };
    if party != actor
        || frozen["leg"] != role.own()
        || current < integer(at)?
        || current < purity_wire::uint(source_at).map_err(|_| invalid())?
        || policy.min_confirmations == 0
        || policy.max_age == 0
        || policy.max_age > 30
    {
        return Err(invalid());
    }
    let target_leg = if role.is_initiator() {
        terms.second()
    } else {
        terms.first()
    };
    purity_swap::check_signed_reveal_chain_risk(terms.terms(), &target_leg.chain_profile, &policy)
        .map_err(|_| invalid())?;
    let clock = integer(&p.clock_uncertainty)?;
    if clock
        < purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
            .map_err(|_| invalid())?
    {
        return Err(invalid());
    }
    let raw_request: Value = decode(request)?;
    let point = OutPoint::new(
        t.funding_txid.parse().map_err(|_| invalid())?,
        integer(&t.funding_vout)?
            .try_into()
            .map_err(|_| invalid())?,
    );
    let mut notice_context = ctx;
    let notice = match role {
        RedeemRole::Participant => {
            // The accepted first notice predates the second funding freeze, not the agreement.
            notice_context.now_utc = at.into();
            &raw_request["first_notice"]
        }
        RedeemRole::Initiator(notice) => {
            // The second notice can arrive after the original first funding freeze.
            notice_context.now_utc = now.into();
            if notice["payload"]["ready_events"]
                != json!([
                    raw_request["funding"]["initiator_ready"],
                    raw_request["funding"]["participant_ready"]
                ])
            {
                return Err(invalid());
            }
            notice
        }
    };
    let notice_id = notice_binding(&notice_context, &agreement, notice, role.target(), point)?;
    for hash in [
        &t.chain_profile,
        &t.tip_hash,
        &t.tip_chainwork,
        &t.funding_txid,
        &t.funding_block,
    ] {
        if hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid());
        }
    }
    let height = integer(&t.tip_height)?;
    let creation = integer(&t.funding_height)?;
    let confirms = integer(&t.confirmations)?;
    let lock = purity_wire::uint(&terms.terms()[role.target()]["refund_locktime"])
        .map_err(|_| invalid())?;
    let observed = integer(&t.observed_at_utc)?;
    if t.chain_profile != target_leg.chain_profile
        || point.vout != 0
        || creation == 0
        || creation > height
        || confirms != height - creation + 1
        || confirms < u64::from(policy.min_confirmations)
        || chainwork(&t.chainwork_delta).is_none_or(|work| work < policy.min_chainwork_delta)
        || integer(&t.amount_sat)? != target_leg.amount
        || t.script_pubkey != hex::encode(target_leg.htlc.script_pubkey().as_bytes())
        || integer(&t.refund_locktime)? != lock
        || t.declared_fee_budget != p.fee_sat
        || current < observed
        || integer(&t.mtp)? > u64::from(u32::MAX)
    {
        return Err(invalid());
    }
    let margin = [
        clock,
        policy.mtp_advance,
        policy.mtp_lag,
        policy.confirmation_budget,
        policy.observation_budget,
        policy.reorg_margin,
        policy.fee_bump_margin,
    ]
    .into_iter()
    .try_fold(0u64, |n, v| n.checked_add(v).ok_or_else(invalid))?;
    let safe = integer(&t.mtp)?.checked_add(margin).ok_or_else(invalid)? < lock;
    if !safe && !p.allow_refund_race {
        return Err(invalid());
    }
    let expires = observed
        .checked_add(policy.max_age)
        .ok_or_else(invalid)?
        .min(current.checked_add(30).ok_or_else(invalid)?);
    if current > expires {
        return Err(invalid());
    }
    let spend=json!({"leg":role.target(),"branch":"redeem","funding_txid":t.funding_txid,"funding_vout":"0","fee_sat":p.fee_sat,"local_fee_cap":p.local_fee_cap,"local_min_net_amount":p.local_min_net_amount}).to_string();
    let template: Value = decode(&build_swap_spend(context, &spend)?)?;
    let mut sizing = transaction(template["unsigned_tx_hex"].as_str().ok_or_else(invalid)?)?;
    sizing.input[0].witness = Witness::from_slice(&[
        vec![0; 73],
        vec![0; 32],
        vec![1],
        target_leg.htlc.script().as_bytes().to_vec(),
    ]);
    let mut plan = json!({"format":"purity-browser-participant-redeem-plan-v1","trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"local_author_pubkey":actor,
        "frozen_funding_txid":frozen["txid"],"frozen_funding_wtxid":frozen["wtxid"],"frozen_at_utc":at,
        "knowledge_id":purity_wire::digest("Purity/BrowserPublicKnowledge/v1",known).map_err(|_| invalid())?,"secret_hash":terms.terms()["secret_hash"],
        "first_notice_event_id":notice_id,"parameters":parameters,"target":target,"spend_request_json":spend,"template":template,
        "required_headroom_seconds":margin.to_string(),"refund_race":!safe,"max_vsize":sizing.vsize().to_string(),"prepared_at_utc":now,"expires_at_utc":expires.to_string(),
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false});
    if role.is_initiator() {
        plan["format"] = json!("purity-browser-initiator-redeem-plan-v1");
        plan.as_object_mut()
            .ok_or_else(invalid)?
            .remove("first_notice_event_id");
        plan["second_notice_event_id"] = json!(notice_id);
    }
    Ok(plan)
}

struct PublicRedeemPlan {
    context: String,
    plan: Value,
    secret: Zeroizing<Vec<u8>>,
    initiator: bool,
}
impl PublicRedeemPlan {
    fn new(
        source: (&str, &str),
        owner_json: &str,
        public_knowledge: &str,
        parameters: &str,
        scan: &BrowserOutpointScan,
        now: &str,
        role: RedeemRole<'_>,
    ) -> Result<Self, JsValue> {
        let (context, request) = source;
        let owner: Owner = decode(owner_json)?;
        let actor = owner.local_author_pubkey.as_str();
        let at = owner.frozen_at_utc.as_str();
        let ctx: Context = decode(context)?;
        let agreement = ctx.agreement()?;
        let known = knowledge(context, request, actor, at, public_knowledge, role)?;
        let p: Parameters = decode(parameters)?;
        let mut proof_policy = p.policy.approved()?;
        // Node mempool/replacement requirements remain separate positive-hint gates, not header claims.
        proof_policy.require_mempool = false;
        proof_policy.require_replacement = false;
        let (_, target, scan_expires) = chain_input(
            scan,
            if role.is_initiator() {
                agreement.validated().second()
            } else {
                agreement.validated().first()
            },
            &proof_policy,
            integer(&p.fee_sat)?,
            integer(now)?,
            purity_wire::uint(&agreement.validated().terms()[role.target()]["refund_locktime"])
                .map_err(|_| invalid())?,
        )?;
        let mut plan = plan_body(
            (context, request),
            &owner,
            &known,
            &decode(parameters)?,
            &target,
            now,
            role,
        )?;
        let expiry =
            integer(plan["expires_at_utc"].as_str().ok_or_else(invalid)?)?.min(scan_expires);
        plan["expires_at_utc"] = json!(expiry.to_string());
        let raw = known["secret_hex"].as_str().ok_or_else(invalid)?;
        let secret = Zeroizing::new(hex::decode(raw).map_err(|_| invalid())?);
        if secret.len() != 32 || sha256::Hash::hash(&secret).to_string() != plan["secret_hash"] {
            return Err(invalid());
        }
        Ok(Self {
            context: context.into(),
            plan,
            secret,
            initiator: role.is_initiator(),
        })
    }
    pub fn finish(&self, now: &str) -> Result<String, JsValue> {
        let current = integer(now)?;
        if current < integer(self.plan["prepared_at_utc"].as_str().ok_or_else(invalid)?)?
            || current > integer(self.plan["expires_at_utc"].as_str().ok_or_else(invalid)?)?
        {
            return Err(invalid());
        }
        Ok(self.plan.to_string())
    }
    pub fn verify_signature(&self, signature: &str, now: &str) -> Result<String, JsValue> {
        self.finish(now)?;
        let mut result: Value = decode(&verify_swap_spend_signature(
            &self.context,
            self.plan["spend_request_json"]
                .as_str()
                .ok_or_else(invalid)?,
            self.plan["template"]["unsigned_tx_hex"]
                .as_str()
                .ok_or_else(invalid)?,
            signature,
        )?)?;
        result["plan"] = self.plan.clone();
        Ok(result.to_string())
    }
    pub fn assemble(&self, signature: &str, now: &str) -> Result<String, JsValue> {
        self.verify_signature(signature, now)?;
        let context: Context = decode(&self.context)?;
        let agreement = context.agreement()?;
        let leg = if self.initiator {
            agreement.validated().second()
        } else {
            agreement.validated().first()
        };
        let mut tx = transaction(
            self.plan["template"]["unsigned_tx_hex"]
                .as_str()
                .ok_or_else(invalid)?,
        )?;
        tx.input[0].witness = Witness::from_slice(&[
            hex::decode(signature).map_err(|_| invalid())?,
            self.secret.to_vec(),
            vec![1],
            leg.htlc.script().as_bytes().to_vec(),
        ]);
        leg.htlc
            .verify_signed_spend(
                &tx,
                tx.input[0].previous_output,
                &TxOut {
                    value: Amount::from_sat(leg.amount),
                    script_pubkey: leg.htlc.script_pubkey(),
                },
                false,
            )
            .map_err(|_| invalid())?;
        Ok(json!({"format":if self.initiator { "purity-browser-initiator-redeem-v1" } else { "purity-browser-participant-redeem-v1" },"plan":self.plan,"signature_hex":signature,"signed_tx_hex":hex::encode(serialize(&tx)),"txid":tx.compute_txid().to_string(),"wtxid":tx.compute_wtxid().to_string(),
            "secret_hash":self.plan["secret_hash"],"fee_sat":self.plan["parameters"]["fee_sat"],"vsize":tx.vsize().to_string(),"assembled_at_utc":now,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false}).to_string())
    }
}

fn validate_public_redeem(
    source: (&str, &str),
    actor: &str,
    at: &str,
    public_knowledge: &str,
    record: &str,
    role: RedeemRole<'_>,
) -> Result<String, JsValue> {
    let (context, request) = source;
    let saved = local(record)?;
    let known = knowledge(context, request, actor, at, public_knowledge, role)?;
    let owner = Owner {
        local_author_pubkey: actor.into(),
        frozen_at_utc: at.into(),
    };
    let plan = &saved["plan"];
    let mut expected = plan_body(
        (context, request),
        &owner,
        &known,
        &plan["parameters"],
        &plan["target"],
        plan["prepared_at_utc"].as_str().ok_or_else(invalid)?,
        role,
    )?;
    let expiry = integer(plan["expires_at_utc"].as_str().ok_or_else(invalid)?)?;
    if expiry < integer(plan["prepared_at_utc"].as_str().ok_or_else(invalid)?)?
        || expiry > integer(expected["expires_at_utc"].as_str().ok_or_else(invalid)?)?
    {
        return Err(invalid());
    }
    expected["expires_at_utc"] = json!(expiry.to_string());
    if *plan != expected {
        return Err(invalid());
    }
    let secret = Zeroizing::new(
        hex::decode(known["secret_hex"].as_str().ok_or_else(invalid)?).map_err(|_| invalid())?,
    );
    let rebuilt = PublicRedeemPlan {
        context: context.into(),
        plan: expected,
        secret,
        initiator: role.is_initiator(),
    };
    let result = rebuilt.assemble(
        saved["signature_hex"].as_str().ok_or_else(invalid)?,
        saved["assembled_at_utc"].as_str().ok_or_else(invalid)?,
    )?;
    if local(&result)? != saved {
        return Err(invalid());
    }
    Ok(result)
}

#[wasm_bindgen]
pub struct BrowserParticipantRedeemPlan {
    inner: PublicRedeemPlan,
}
#[wasm_bindgen]
impl BrowserParticipantRedeemPlan {
    #[wasm_bindgen(constructor)]
    pub fn new(
        context: &str,
        request: &str,
        owner_json: &str,
        public_knowledge: &str,
        parameters: &str,
        scan: &BrowserOutpointScan,
        now: &str,
    ) -> Result<Self, JsValue> {
        Ok(Self {
            inner: PublicRedeemPlan::new(
                (context, request),
                owner_json,
                public_knowledge,
                parameters,
                scan,
                now,
                RedeemRole::Participant,
            )?,
        })
    }
    pub fn finish(&self, now: &str) -> Result<String, JsValue> {
        self.inner.finish(now)
    }
    pub fn verify_signature(&self, signature: &str, now: &str) -> Result<String, JsValue> {
        self.inner.verify_signature(signature, now)
    }
    pub fn assemble(&self, signature: &str, now: &str) -> Result<String, JsValue> {
        self.inner.assemble(signature, now)
    }
}
#[wasm_bindgen]
pub fn validate_browser_participant_redeem(
    context: &str,
    request: &str,
    actor: &str,
    at: &str,
    public_knowledge: &str,
    record: &str,
) -> Result<String, JsValue> {
    validate_public_redeem(
        (context, request),
        actor,
        at,
        public_knowledge,
        record,
        RedeemRole::Participant,
    )
}
#[wasm_bindgen]
pub struct BrowserInitiatorRedeemPlan {
    inner: PublicRedeemPlan,
}
#[wasm_bindgen]
impl BrowserInitiatorRedeemPlan {
    // The public ABI binds the independently received second notice explicitly.
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(constructor)]
    pub fn new(
        context: &str,
        request: &str,
        owner_json: &str,
        public_knowledge: &str,
        second_notice: &str,
        parameters: &str,
        scan: &BrowserOutpointScan,
        now: &str,
    ) -> Result<Self, JsValue> {
        let notice = decode(second_notice)?;
        Ok(Self {
            inner: PublicRedeemPlan::new(
                (context, request),
                owner_json,
                public_knowledge,
                parameters,
                scan,
                now,
                RedeemRole::Initiator(&notice),
            )?,
        })
    }
    pub fn finish(&self, now: &str) -> Result<String, JsValue> {
        self.inner.finish(now)
    }
    pub fn verify_signature(&self, signature: &str, now: &str) -> Result<String, JsValue> {
        self.inner.verify_signature(signature, now)
    }
    pub fn assemble(&self, signature: &str, now: &str) -> Result<String, JsValue> {
        self.inner.assemble(signature, now)
    }
}
#[wasm_bindgen]
pub fn validate_browser_initiator_redeem(
    context: &str,
    request: &str,
    actor: &str,
    at: &str,
    public_knowledge: &str,
    second_notice: &str,
    record: &str,
) -> Result<String, JsValue> {
    let notice = decode(second_notice)?;
    validate_public_redeem(
        (context, request),
        actor,
        at,
        public_knowledge,
        record,
        RedeemRole::Initiator(&notice),
    )
}
