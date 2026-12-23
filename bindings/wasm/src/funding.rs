use crate::{
    chain::electrum_path,
    risk::notice_binding,
    swap::integer,
    transactions::{
        decode, finalize_funding_plan, transaction, Context, Funding, FundingPlan, FundingSignature,
    },
};
use bitcoin::{
    consensus::serialize,
    hashes::{sha256, Hash},
    pow::Work,
    BlockHash, OutPoint, Transaction, Wtxid,
};
use purity_chain_backends::{ObservationSource, RegtestHeaderPath, VerifiedInclusion};
use purity_swap::{ObservedChainCapabilities, SignedAgreement};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid or unsupported browser funding review")
}

mod decimal {
    use serde::{de::Error, Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&value.to_string())
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
        let raw = String::deserialize(deserializer)?;
        purity_wire::uint(&serde_json::Value::String(raw)).map_err(D::Error::custom)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    #[serde(with = "decimal")]
    max_own_amount: u64,
    #[serde(with = "decimal")]
    min_root_depth: u64,
    #[serde(with = "decimal")]
    min_first_confirmations: u64,
    #[serde(with = "decimal")]
    min_first_chainwork_delta: u64,
    #[serde(with = "decimal")]
    max_fee_sat: u64,
    #[serde(with = "decimal")]
    max_tip_age_seconds: u64,
    #[serde(with = "decimal")]
    min_refund_headroom_seconds: u64,
}
impl Policy {
    fn valid(&self) -> bool {
        (1..=2_100_000_000_000_000).contains(&self.max_own_amount)
            && (1..=2_100_000_000_000_000).contains(&self.max_fee_sat)
            && self.min_root_depth > 0
            && self.min_first_confirmations > 0
            && self.min_first_chainwork_delta > 0
            && self.max_tip_age_seconds > 0
            && self.min_refund_headroom_seconds > 0
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    signed_tx_hex: String,
    change_pubkey: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    funding: Funding,
    candidate: Candidate,
    policy: Policy,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    first_notice: Option<Value>,
}

fn check_local_request(
    request: &Request,
    agreement: &SignedAgreement,
    local_author: &str,
) -> Result<(), JsValue> {
    let first = request.funding.leg == "first";
    let leg = if first {
        agreement.validated().first()
    } else {
        agreement.validated().second()
    };
    if !request.policy.valid()
        || local_author != local_funder(agreement, &request.funding.leg)?
        || first == request.first_notice.is_some()
        || leg.amount > request.policy.max_own_amount
        || integer(&request.funding.local_fee_cap)? > request.policy.max_fee_sat
    {
        return Err(invalid());
    }
    Ok(())
}

fn local_funder(agreement: &SignedAgreement, leg: &str) -> Result<String, JsValue> {
    let terms = agreement.validated().terms();
    let initiator = terms["initiator_party"] == "maker";
    let maker = match leg {
        "first" => initiator,
        "second" => !initiator,
        _ => return Err(invalid()),
    };
    terms[if maker {
        "maker_pubkey"
    } else {
        "taker_pubkey"
    }]
    .as_str()
    .map(str::to_owned)
    .ok_or_else(invalid)
}

fn verified_candidate(
    context: &Context,
    request: &Request,
    agreement: &SignedAgreement,
) -> Result<(FundingPlan, Transaction), JsValue> {
    let plan = request.funding.plan(context, agreement)?;
    let signed = transaction(&request.candidate.signed_tx_hex)?;
    if signed.input.len() != plan.tx.input.len() {
        return Err(invalid());
    }
    let mut records = Vec::new();
    for input in &signed.input {
        let items = input.witness.iter().collect::<Vec<_>>();
        if items.len() != 2 {
            return Err(invalid());
        }
        records.push(json!({"signature_hex":hex::encode(items[0]),"pubkey":hex::encode(items[1])}));
    }
    let records: Vec<FundingSignature> = decode(&Value::Array(records).to_string())?;
    // Preserve the former public finalizer's byte limits after the historical UTC update.
    if serde_json::to_string(context).map_err(|_| invalid())?.len() > 32768
        || serde_json::to_string(&request.funding)
            .map_err(|_| invalid())?
            .len()
            > 32768
    {
        return Err(invalid());
    }
    let output = finalize_funding_plan(
        agreement,
        &request.funding,
        &plan,
        &hex::encode(serialize(&plan.tx)),
        &records,
        &request.candidate.change_pubkey,
    )?;
    if output["signed_tx_hex"] != request.candidate.signed_tx_hex {
        return Err(invalid());
    }
    Ok((plan, signed))
}

pub(super) fn verify_confirmed_funding_witnesses<'a>(
    transaction: &Transaction,
    prevouts: &[bitcoin::TxOut],
    witnesses: impl ExactSizeIterator<Item = &'a bitcoin::Witness>,
) -> Result<(), JsValue> {
    use bitcoin::{
        sighash::{EcdsaSighashType, SighashCache},
        PublicKey, ScriptBuf,
    };
    if witnesses.len() != transaction.input.len() || prevouts.len() != witnesses.len() {
        return Err(invalid());
    }
    let secp = bitcoin::secp256k1::Secp256k1::verification_only();
    let mut cache = SighashCache::new(transaction);
    for (index, (witness, prevout)) in witnesses.zip(prevouts).enumerate() {
        let mut items = witness.iter();
        let signature_bytes = items.next().ok_or_else(invalid)?;
        let signature =
            bitcoin::ecdsa::Signature::from_slice(signature_bytes).map_err(|_| invalid())?;
        let public =
            PublicKey::from_slice(items.next().ok_or_else(invalid)?).map_err(|_| invalid())?;
        if items.next().is_some()
            || signature.sighash_type != EcdsaSighashType::All
            || signature.to_vec() != signature_bytes
            || ScriptBuf::new_p2wpkh(&public.wpubkey_hash().map_err(|_| invalid())?)
                != prevout.script_pubkey
        {
            return Err(invalid());
        }
        let digest = cache
            .p2wpkh_signature_hash(
                index,
                &prevout.script_pubkey,
                prevout.value,
                EcdsaSighashType::All,
            )
            .map_err(|_| invalid())?;
        let mut normalized = signature.signature;
        // LOW_S is local creation policy; a confirmed valid witness may use high S.
        normalized.normalize_s();
        secp.verify_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(digest.to_byte_array()),
            &normalized,
            &public.inner,
        )
        .map_err(|_| invalid())?;
    }
    Ok(())
}

pub(super) fn verify_frozen_witness_variant(
    context: &str,
    request: &str,
    frozen_at: &str,
    signed: &Transaction,
    confirmed: &Transaction,
) -> Result<(), JsValue> {
    if confirmed == signed {
        return Ok(());
    }
    let mut context: Context = decode(context)?;
    context.now_utc = frozen_at.into();
    let request: Request = decode(request)?;
    let plan = request.funding.plan(&context, &context.agreement()?)?;
    verify_confirmed_funding_witnesses(
        signed,
        &plan.prevouts,
        confirmed.input.iter().map(|input| &input.witness),
    )
}

#[wasm_bindgen]
pub fn observe_electrum_browser_funding(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    frozen_at_utc: &str,
    profile_json: &str,
    proof_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let result = electrum_browser_funding(
        context_json,
        request_json,
        local_author,
        frozen_at_utc,
        profile_json,
        proof_json,
        now_utc,
    )?;
    Ok(json!({"observation":result.observation,"spend":result.spend}).to_string())
}

pub(super) struct ElectrumFunding {
    pub frozen: Value,
    pub observation: Value,
    pub spend: Option<Value>,
    pub unspent: bool,
    pub mtp: u64,
}

pub(super) fn electrum_browser_funding(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    frozen_at_utc: &str,
    profile_json: &str,
    proof_json: &str,
    now_utc: &str,
) -> Result<ElectrumFunding, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct FundingProof {
        evidence: Value,
        outpoint: crate::electrum::IndexedOutpoint,
        max_age: String,
        start_height: String,
    }
    if proof_json.len() > 16_100_000 {
        return Err(invalid());
    }
    let proof: FundingProof = serde_json::from_str(proof_json).map_err(|_| invalid())?;
    let (_, path) = electrum_path(
        profile_json,
        &proof.evidence.to_string(),
        now_utc,
        &proof.max_age,
    )?;
    let tip = path.tip_observation();
    let start = integer(&proof.start_height)?;
    let now = integer(now_utc)?;
    let frozen: Value = serde_json::from_str(&validate_frozen_browser_funding(
        context_json,
        request_json,
        local_author,
        frozen_at_utc,
    )?)
    .map_err(|_| invalid())?;
    if tip.source != ObservationSource::Electrum
        || frozen["chain_profile"] != tip.profile
        || now < integer(frozen_at_utc)?
        || start == 0
        || start > tip.height
    {
        return Err(invalid());
    }
    let signed = transaction(frozen["signed_tx_hex"].as_str().ok_or_else(invalid)?)?;
    let prevout = signed.output.first().ok_or_else(invalid)?;
    let unspent = proof.outpoint.available;
    let observed = proof.outpoint.observe_frozen(&path, &signed, prevout)?;
    if let Some(row) = &observed.funding {
        verify_frozen_witness_variant(
            context_json,
            request_json,
            frozen_at_utc,
            &signed,
            &row.transaction,
        )?;
    }
    let observed_funding = observed.funding.filter(|row| row.height >= start);
    let spent = observed_funding.is_some() && observed.spend.is_some();
    let funding = observed_funding.as_ref().map(|row| json!({
        "txid":frozen["txid"],"confirmed_wtxid":row.transaction.compute_wtxid(),"vout":"0",
        "amount_sat":prevout.value.to_sat().to_string(),"script_pubkey":hex::encode(prevout.script_pubkey.as_bytes()),
        "creation_height":row.height.to_string(),"creation_block_hash":row.block,"is_coinbase":false,
        "confirmations":row.confirmations.to_string(),
        "chain_status":if spent {"spent"} else {"no_confirmed_spend"},
        "spend":observed.spend.as_ref().map(|(spend,_)| json!({
            "txid":spend.transaction.compute_txid(),"block_hash":spend.block,
            "height":spend.height.to_string(),"confirmations":spend.confirmations.to_string(),
        })),
    }));
    let expires = tip
        .observed_at_utc
        .checked_add(integer(&proof.max_age)?)
        .ok_or_else(invalid)?;
    let mut observation = json!({
        "format":"purity-browser-funding-observation-v1","profile":tip.profile,"network":"regtest","source":"electrum",
        "start_height":proof.start_height,"tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),
        "tip_chainwork":tip.chainwork,"observed_at_utc":tip.observed_at_utc.to_string(),
        "checked_at_utc":now_utc,"expires_at_utc":expires.to_string(),"mempool_status":"unknown","utxo_status":"unknown",
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "vout":"0","amount_sat":prevout.value.to_sat().to_string(),"script_pubkey":hex::encode(prevout.script_pubkey.as_bytes()),
        "status":if spent {"confirmed_spent"} else if funding.is_some() {"confirmed_no_confirmed_spend"} else {"not_observed"},
        "funding":funding,
    });
    for key in [
        "trade_id",
        "agreement_id",
        "accept_event_id",
        "local_author_pubkey",
        "leg",
        "txid",
        "wtxid",
    ] {
        observation[key] = frozen[key].clone();
    }
    let mut spend = None;
    if spent {
        let (row, parent_mtp) = observed.spend.ok_or_else(invalid)?;
        let record = spend_record(
            context_json,
            request_json,
            local_author,
            frozen_at_utc,
            observation.clone(),
            &hex::encode(serialize(&row.transaction)),
            parent_mtp,
        )?;
        spend = Some(serde_json::from_str::<Value>(&record).map_err(|_| invalid())?);
    }
    Ok(ElectrumFunding {
        frozen,
        observation,
        spend,
        unspent,
        mtp: tip.mtp,
    })
}

fn spend_record(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    frozen_at_utc: &str,
    observation: Value,
    spending_tx_hex: &str,
    parent_mtp: u64,
) -> Result<String, JsValue> {
    let frozen: Value = serde_json::from_str(&validate_frozen_browser_funding(
        context_json,
        request_json,
        local_author,
        frozen_at_utc,
    )?)
    .map_err(|_| invalid())?;
    for key in [
        "trade_id",
        "agreement_id",
        "accept_event_id",
        "local_author_pubkey",
        "leg",
        "txid",
        "wtxid",
    ] {
        if observation[key] != frozen[key] {
            return Err(invalid());
        }
    }
    if observation["profile"] != frozen["chain_profile"]
        || observation["funds_authorized"] != false
        || observation["broadcast_authorized"] != false
        || observation["secret_exposure_authorized"] != false
    {
        return Err(invalid());
    }
    let funding = transaction(frozen["signed_tx_hex"].as_str().ok_or_else(invalid)?)?;
    let spending = transaction(spending_tx_hex)?;
    let context: Context = decode(context_json)?;
    let agreement = context.agreement()?;
    let terms = agreement.validated();
    let leg = if observation["leg"] == "first" {
        terms.first()
    } else {
        terms.second()
    };
    let prevout = OutPoint::new(funding.compute_txid(), 0);
    if observation["status"] != "confirmed_spent"
        || observation["txid"] != funding.compute_txid().to_string()
        || observation["funding"]["spend"]["txid"] != spending.compute_txid().to_string()
    {
        return Err(invalid());
    }
    let input = spending
        .input
        .iter()
        .find(|input| input.previous_output == prevout)
        .ok_or_else(invalid)?;
    let secret_hash = terms.terms()["secret_hash"].as_str().ok_or_else(invalid)?;
    let secret = input
        .witness
        .iter()
        .find(|item| item.len() == 32 && sha256::Hash::hash(item).to_string() == secret_hash)
        .map(hex::encode);
    let refund = leg
        .htlc
        .verify_signed_spend(&spending, prevout, &funding.output[0], true)
        .is_ok();
    let redeem = leg
        .htlc
        .verify_signed_spend(&spending, prevout, &funding.output[0], false)
        .is_ok();
    let branch = if refund {
        "refund"
    } else if redeem {
        "redeem"
    } else {
        "unknown"
    };
    let agreed = (redeem
        || refund
            && parent_mtp
                > purity_wire::uint(
                    &terms.terms()[observation["leg"].as_str().ok_or_else(invalid)?]
                        ["refund_locktime"],
                )
                .map_err(|_| invalid())?)
        && spending.output[0].script_pubkey
            == if refund {
                leg.refund_script.clone()
            } else {
                leg.payout_script.clone()
            }
        && spending.output[0].value.to_sat() >= leg.min_net_amount
        && leg
            .amount
            .checked_sub(spending.output[0].value.to_sat())
            .is_some_and(|fee| fee > 0 && fee <= leg.fee_cap);
    Ok(json!({"format":"purity-browser-funding-spend-v1","funding_observation":observation,
        "spending_txid":spending.compute_txid().to_string(),"spending_wtxid":spending.compute_wtxid().to_string(),"spending_tx_hex":spending_tx_hex,
        "branch":branch,"agreed_payment":agreed,"spend_parent_mtp":parent_mtp.to_string(),"secret_hash":secret_hash,"secret_hex":secret,
        "funds_authorized":false,"secret_exposure_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn validate_frozen_browser_spend(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    frozen_at_utc: &str,
    record_json: &str,
) -> Result<String, JsValue> {
    let record = purity_wire::parse_local_strict(record_json.as_bytes()).map_err(|_| invalid())?;
    let expected = spend_record(
        context_json,
        request_json,
        local_author,
        frozen_at_utc,
        record["funding_observation"].clone(),
        record["spending_tx_hex"].as_str().ok_or_else(invalid)?,
        integer(record["spend_parent_mtp"].as_str().ok_or_else(invalid)?)?,
    )?;
    if record != serde_json::from_str::<Value>(&expected).map_err(|_| invalid())? {
        return Err(invalid());
    }
    Ok(expected)
}

#[wasm_bindgen]
pub fn validate_frozen_browser_funding(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    frozen_at_utc: &str,
) -> Result<String, JsValue> {
    validate_frozen_browser_funding_with_agreements(
        context_json,
        request_json,
        local_author,
        frozen_at_utc,
        None,
    )
}
pub(super) fn validate_frozen_browser_funding_with_agreements(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    frozen_at_utc: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    let mut context: Context = decode(context_json)?;
    let request: Request = decode(request_json)?;
    let frozen = integer(frozen_at_utc)?;
    if frozen < integer(&context.now_utc)? {
        return Err(invalid());
    }
    context.now_utc = frozen_at_utc.into();
    let agreement = context.agreement_with(agreements)?;
    check_local_request(&request, &agreement, local_author)?;
    agreement
        .validated()
        .check_funding_utc_headroom(frozen, request.policy.min_refund_headroom_seconds)
        .map_err(|_| invalid())?;
    let capability = ObservedChainCapabilities {
        confirmed_scan: true,
        mempool_query: false,
        full_rbf: false,
    };
    agreement
        .validated()
        .check_funding_backend_capabilities(capability, capability)
        .map_err(|_| invalid())?;
    if let Some(notice) = &request.first_notice {
        if notice["payload"]["ready_events"]
            != json!([
                request.funding.initiator_ready,
                request.funding.participant_ready
            ])
        {
            return Err(invalid());
        }
        let outpoint = bitcoin::OutPoint {
            txid: notice["payload"]["txid"]
                .as_str()
                .ok_or_else(invalid)?
                .parse()
                .map_err(|_| invalid())?,
            vout: u32::try_from(
                purity_wire::uint(&notice["payload"]["vout"]).map_err(|_| invalid())?,
            )
            .map_err(|_| invalid())?,
        };
        notice_binding(&context, &agreement, notice, "first", outpoint)?;
    }
    let (_, signed) = verified_candidate(&context, &request, &agreement)?;
    let terms = agreement.validated();
    let leg = if request.funding.leg == "first" {
        terms.first()
    } else {
        terms.second()
    };
    Ok(json!({"trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"accept_event_id":agreement.accept_event_id(),
        "local_author_pubkey":local_author,"leg":request.funding.leg,"chain_profile":leg.chain_profile,
        "txid":signed.compute_txid().to_string(),"wtxid":signed.compute_wtxid().to_string(),"signed_tx_hex":request.candidate.signed_tx_hex,
        "frozen_at_utc":frozen_at_utc,"funds_authorized":false,"broadcast_authorized":false}).to_string())
}

#[wasm_bindgen]
pub struct BrowserFundingReview {
    context: Context,
    request: Request,
    agreement: SignedAgreement,
    plan: FundingPlan,
    signed: Transaction,
    first_path: RegtestHeaderPath,
    second_path: RegtestHeaderPath,
    inputs: Vec<Value>,
    first_funding: Option<Value>,
    electrum_inputs: Vec<(Wtxid, u64, BlockHash)>,
    first_funding_witness: Option<Wtxid>,
    request_json: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumFundingInput {
    root_height: String,
    root_vout: String,
    intended_coinbase: crate::electrum::IndexedCoinbase,
    opposite_coinbase: crate::electrum::IndexedCoinbase,
    steps: Vec<ElectrumFundingStep>,
    terminal: crate::electrum::IndexedOutpoint,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumFundingStep {
    txid: bitcoin::Txid,
    height: String,
    next_output_vout: String,
    previous: crate::electrum::IndexedOutpoint,
}

impl ElectrumFundingInput {
    fn verify(
        self,
        intended: &RegtestHeaderPath,
        opposite: &RegtestHeaderPath,
        expected: OutPoint,
        now_utc: &str,
        policy: ElectrumInputPolicy,
    ) -> Result<(Value, crate::electrum::IndexedConfirmed), JsValue> {
        let ElectrumInputPolicy {
            min_root_height,
            min_root_depth,
            max_age,
            pending_spender,
        } = policy;
        let now = integer(now_utc)?;
        let tip = intended.tip_observation();
        let other_tip = opposite.tip_observation();
        if tip.source != ObservationSource::Electrum
            || other_tip.source != ObservationSource::Electrum
        {
            return Err(invalid());
        }
        let height = integer(&self.root_height)?;
        let vout = u32::try_from(integer(&self.root_vout)?).map_err(|_| invalid())?;
        if self.steps.len() > 128
            || height <= min_root_height
            || min_root_depth == 0
            || height > tip.height
            || height > other_tip.height
            || !tip.is_fresh(now, max_age)
            || !other_tip.is_fresh(now, max_age)
        {
            return Err(invalid());
        }
        let root = self.intended_coinbase.confirm(intended, height, vout)?;
        let other_root = self.opposite_coinbase.confirm(opposite, height, 0)?;
        let root_txid = root.transaction.compute_txid();
        if root_txid == other_root.transaction.compute_txid()
            || root.block == other_root.block
            || root.confirmations < min_root_depth
            || other_root.confirmations < min_root_depth
            || self.steps.is_empty() && root.confirmations < 100
        {
            return Err(invalid());
        }
        let root_block = root.block;
        let root_depth = root.confirmations;
        let mut current = root;
        let mut point = OutPoint::new(root_txid, vout);
        let mut seen = std::collections::BTreeSet::from([root_txid]);
        for (i, step) in self.steps.into_iter().enumerate() {
            let script = &current
                .transaction
                .output
                .get(point.vout as usize)
                .ok_or_else(invalid)?
                .script_pubkey;
            let (previous, spend) = step.previous.confirm(intended, point, script)?;
            let spend = spend.ok_or_else(invalid)?;
            if previous.transaction != current.transaction
                || previous.block != current.block
                || previous.height != current.height
                || spend.height != integer(&step.height)?
                || i == 0 && spend.height - height < 100
                || spend.transaction.compute_txid() != step.txid
                || !seen.insert(step.txid)
            {
                return Err(invalid());
            }
            point = OutPoint::new(
                step.txid,
                u32::try_from(integer(&step.next_output_vout)?).map_err(|_| invalid())?,
            );
            current = spend;
        }
        let prevout = current
            .transaction
            .output
            .get(point.vout as usize)
            .ok_or_else(invalid)?;
        if point != expected || !prevout.script_pubkey.is_p2wpkh() || prevout.value.to_sat() == 0 {
            return Err(invalid());
        }
        let terminal = if let Some(pending) = pending_spender {
            self.terminal.confirmed_spent_by_pending(
                intended,
                expected,
                &prevout.script_pubkey,
                pending,
            )?
        } else {
            let (terminal, spend) =
                self.terminal
                    .confirm(intended, expected, &prevout.script_pubkey)?;
            if spend.is_some() {
                return Err(invalid());
            }
            terminal
        };
        if terminal.transaction != current.transaction
            || terminal.block != current.block
            || terminal.height != current.height
        {
            return Err(invalid());
        }
        let expires = tip
            .observed_at_utc
            .min(other_tip.observed_at_utc)
            .checked_add(max_age)
            .ok_or_else(invalid)?;
        let ancestry = json!({
            "network":"regtest","source":"electrum","outpoint_txid":point.txid.to_string(),
            "outpoint_vout":point.vout.to_string(),"amount_sat":prevout.value.to_sat().to_string(),
            "script_pubkey":hex::encode(prevout.script_pubkey.as_bytes()),"intended_profile":tip.profile,
            "opposite_profile":other_tip.profile,"intended_tip":tip.tip_hash,"opposite_tip":other_tip.tip_hash,
            "root_txid":root_txid.to_string(),"root_height":height.to_string(),"intended_root_block":root_block.to_string(),
            "opposite_root_block":other_root.block.to_string(),"intended_root_depth":root_depth.to_string(),
            "opposite_root_depth":other_root.confirmations.to_string(),"checked_at_utc":now_utc,
            "expires_at_utc":expires.to_string(),"utxo_status":"unknown","funds_authorized":false,
        });
        Ok((ancestry, terminal))
    }
}

struct ElectrumInputPolicy<'a> {
    min_root_height: u64,
    min_root_depth: u64,
    max_age: u64,
    pending_spender: Option<&'a Transaction>,
}

#[wasm_bindgen]
pub fn verify_browser_electrum_isolated_input(
    intended_profile: &str,
    intended_evidence: &str,
    opposite_profile: &str,
    opposite_evidence: &str,
    now: &str,
    age: &str,
    request_json: &str,
) -> Result<String, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        txid: bitcoin::Txid,
        vout: String,
        min_root_height: String,
        min_root_depth: String,
        proof: ElectrumFundingInput,
        expected_pending_spender: Option<String>,
    }
    if request_json.len() > 16_802_080 {
        return Err(invalid());
    }
    let request: Request = serde_json::from_str(request_json).map_err(|_| invalid())?;
    let (intended_profile, intended) =
        electrum_path(intended_profile, intended_evidence, now, age)?;
    let (opposite_profile, opposite) =
        electrum_path(opposite_profile, opposite_evidence, now, age)?;
    if intended_profile.chain() == opposite_profile.chain() {
        return Err(invalid());
    }
    let vout = u32::try_from(integer(&request.vout)?).map_err(|_| invalid())?;
    let pending = request
        .expected_pending_spender
        .as_deref()
        .map(transaction)
        .transpose()?;
    let (ancestry, terminal) = request.proof.verify(
        &intended,
        &opposite,
        OutPoint::new(request.txid, vout),
        now,
        ElectrumInputPolicy {
            min_root_height: integer(&request.min_root_height)?,
            min_root_depth: integer(&request.min_root_depth)?,
            max_age: integer(age)?,
            pending_spender: pending.as_ref(),
        },
    )?;
    let tip = intended.tip_observation();
    let expires = ancestry["expires_at_utc"].clone();
    let consumption = terminal.unspent_description(
        OutPoint::new(request.txid, vout),
        tip,
        now,
        expires.as_str().ok_or_else(invalid)?,
    )?;
    let mut result = json!({"ancestry":ancestry,"consumption":consumption,"checked_at_utc":now,"expires_at_utc":expires,
        "mempool_status":"unknown","funds_authorized":false});
    if let Some(pending) = pending {
        result["pending_spender"] =
            json!({"txid":pending.compute_txid(),"wtxid":pending.compute_wtxid()});
    }
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn verify_browser_electrum_cpfp_change(
    profile: &str,
    evidence: &str,
    now: &str,
    age: &str,
    parent_hex: &str,
    outpoint_json: &str,
) -> Result<String, JsValue> {
    if outpoint_json.len() > 1_610_000 {
        return Err(invalid());
    }
    let (_, path) = electrum_path(profile, evidence, now, age)?;
    let parent = transaction(parent_hex)?;
    let output = parent.output.get(1).ok_or_else(invalid)?;
    if !output.script_pubkey.is_p2wpkh() || output.value.to_sat() < 546 {
        return Err(invalid());
    }
    let txid = parent.compute_txid();
    let indexed: crate::electrum::IndexedOutpoint =
        serde_json::from_str(outpoint_json).map_err(|_| invalid())?;
    indexed.available_pending_output(&path, OutPoint::new(txid, 1), &parent)?;
    Ok(json!({"txid":txid,"wtxid":parent.compute_wtxid(),"vout":"1",
        "amount_sat":output.value.to_sat().to_string(),"script_pubkey":hex::encode(output.script_pubkey.as_bytes())}).to_string())
}

impl BrowserFundingReview {
    pub(super) fn frozen_record(&self, now_utc: &str) -> Result<Value, JsValue> {
        let review: Value = serde_json::from_str(&self.finish(now_utc)?).map_err(|_| invalid())?;
        let terms = self.agreement.validated();
        Ok(
            json!({"format":"purity-browser-frozen-funding-v1","trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),
            "accept_event_id":self.agreement.accept_event_id(),"local_author_pubkey":local_funder(&self.agreement,&self.request.funding.leg)?,
            "leg":self.request.funding.leg,"chain_profile":review["chain_profile"],"request_json":self.request_json,
            "signed_tx_hex":self.request.candidate.signed_tx_hex,"txid":self.signed.compute_txid().to_string(),"wtxid":self.signed.compute_wtxid().to_string(),
            "review":review,"frozen_at_utc":now_utc,"funds_authorized":false,"broadcast_authorized":false}),
        )
    }
    fn check_time(&self, now: u64) -> Result<u64, JsValue> {
        let policy = &self.request.policy;
        let terms = self.agreement.validated();
        if now < integer(&self.context.now_utc)?
            || !self
                .first_path
                .tip_observation()
                .is_fresh(now, policy.max_tip_age_seconds)
            || !self
                .second_path
                .tip_observation()
                .is_fresh(now, policy.max_tip_age_seconds)
        {
            return Err(invalid());
        }
        terms
            .check_funding_utc_headroom(now, policy.min_refund_headroom_seconds)
            .map_err(|_| invalid())?;
        terms
            .check_funding_mtp_headroom(
                self.first_path.tip_observation().mtp,
                self.second_path.tip_observation().mtp,
            )
            .map_err(|_| invalid())?;
        let capability = ObservedChainCapabilities {
            confirmed_scan: true,
            mempool_query: false,
            full_rbf: false,
        };
        terms
            .check_funding_backend_capabilities(capability, capability)
            .map_err(|_| invalid())?;
        let mut context = self.context.clone();
        context.now_utc = now.to_string();
        self.request.funding.plan(&context, &self.agreement)?;
        let cutoff = if self.request.funding.leg == "first" {
            terms.first_funding_utc()
        } else {
            terms.second_funding_utc()
        };
        let mut expires = cutoff.checked_sub(1).ok_or_else(invalid)?;
        for path in [&self.first_path, &self.second_path] {
            expires = expires.min(
                path.tip_observation()
                    .observed_at_utc
                    .checked_add(policy.max_tip_age_seconds)
                    .ok_or_else(invalid)?,
            );
        }
        for ready in [
            &self.request.funding.initiator_ready,
            &self.request.funding.participant_ready,
        ] {
            expires = expires.min(
                purity_wire::uint(&ready["expires_at"])
                    .map_err(|_| invalid())?
                    .checked_sub(1)
                    .ok_or_else(invalid)?,
            );
            for point in ready["payload"]["observation_start"]
                .as_array()
                .ok_or_else(invalid)?
            {
                let path = if point["chain_profile"] == terms.first().chain_profile {
                    &self.first_path
                } else {
                    &self.second_path
                };
                let height = purity_wire::uint(&point["height"]).map_err(|_| invalid())?;
                if path
                    .block_hash_at(height)
                    .map(|hash| hash.to_string())
                    .as_deref()
                    != point["block_hash"].as_str()
                {
                    return Err(invalid());
                }
            }
        }
        Ok(expires)
    }

    fn record_first_funding(
        &mut self,
        point: OutPoint,
        creation: VerifiedInclusion,
        work: [u8; 32],
    ) -> Result<(), JsValue> {
        let terms = self.agreement.validated();
        let notice = self.request.first_notice.as_ref().ok_or_else(invalid)?;
        if notice["payload"]["ready_events"]
            != json!([
                self.request.funding.initiator_ready,
                self.request.funding.participant_ready
            ])
        {
            return Err(invalid());
        }
        let notice_id = notice_binding(&self.context, &self.agreement, notice, "first", point)?;
        terms
            .check_first_funding_confirmations(
                self.request
                    .policy
                    .min_first_confirmations
                    .max(terms.first_min_confirmations()),
                creation.confirmations,
            )
            .map_err(|_| invalid())?;
        let observed = Work::from_be_bytes(work);
        terms
            .check_first_funding_chainwork(observed)
            .map_err(|_| invalid())?;
        let mut minimum = [0; 32];
        minimum[24..].copy_from_slice(&self.request.policy.min_first_chainwork_delta.to_be_bytes());
        if observed < Work::from_be_bytes(minimum) {
            return Err(invalid());
        }
        self.first_funding = Some(json!({
            "txid":point.txid.to_string(),"vout":point.vout.to_string(),
            "block_hash":creation.block_hash.to_string(),"height":creation.height.to_string(),
            "confirmations":creation.confirmations.to_string(),"chainwork_delta":hex::encode(work),"notice_id":notice_id,
        }));
        Ok(())
    }
}

#[wasm_bindgen]
impl BrowserFundingReview {
    #[wasm_bindgen(constructor)]
    pub fn new(
        context_json: &str,
        request_json: &str,
        first_profile_json: &str,
        first_evidence_json: &str,
        second_profile_json: &str,
        second_evidence_json: &str,
        local_author: &str,
    ) -> Result<BrowserFundingReview, JsValue> {
        let context: Context = decode(context_json)?;
        let request: Request = decode(request_json)?;
        let agreement = context.agreement()?;
        check_local_request(&request, &agreement, local_author)?;
        let now = integer(&context.now_utc)?;
        let age = request.policy.max_tip_age_seconds.to_string();
        let (first_profile, first_path) = electrum_path(
            first_profile_json,
            first_evidence_json,
            &context.now_utc,
            &age,
        )?;
        let (second_profile, second_path) = electrum_path(
            second_profile_json,
            second_evidence_json,
            &context.now_utc,
            &age,
        )?;
        let terms = agreement.validated();
        if first_profile.chain() == second_profile.chain()
            || first_profile.id() != terms.first().chain_profile
            || second_profile.id() != terms.second().chain_profile
        {
            return Err(invalid());
        }
        let (plan, signed) = verified_candidate(&context, &request, &agreement)?;
        let review = Self {
            context,
            request,
            agreement,
            plan,
            signed,
            first_path,
            second_path,
            inputs: Vec::new(),
            first_funding: None,
            electrum_inputs: Vec::new(),
            first_funding_witness: None,
            request_json: request_json.into(),
        };
        review.check_time(now)?;
        Ok(review)
    }

    pub fn add_electrum_input(
        &mut self,
        evidence_json: &str,
        now_utc: &str,
    ) -> Result<(), JsValue> {
        let now = integer(now_utc)?;
        self.check_time(now)?;
        if evidence_json.len() > 16_002_048 {
            return Err(invalid());
        }
        let index = self.inputs.len();
        let expected = self
            .plan
            .tx
            .input
            .get(index)
            .ok_or_else(invalid)?
            .previous_output;
        let (intended, opposite) = if self.request.funding.leg == "first" {
            (&self.first_path, &self.second_path)
        } else {
            (&self.second_path, &self.first_path)
        };
        let evidence: ElectrumFundingInput =
            serde_json::from_str(evidence_json).map_err(|_| invalid())?;
        let (ancestry, terminal) = evidence.verify(
            intended,
            opposite,
            expected,
            now_utc,
            ElectrumInputPolicy {
                min_root_height: 0,
                min_root_depth: self.request.policy.min_root_depth,
                max_age: self.request.policy.max_tip_age_seconds,
                pending_spender: None,
            },
        )?;
        if terminal.transaction.output.get(expected.vout as usize) != self.plan.prevouts.get(index)
        {
            return Err(invalid());
        }
        self.inputs.push(ancestry);
        self.electrum_inputs.push((
            terminal.transaction.compute_wtxid(),
            terminal.height,
            terminal.block,
        ));
        Ok(())
    }

    pub fn add_electrum_first_funding(
        &mut self,
        evidence_json: &str,
        height: &str,
        now_utc: &str,
    ) -> Result<(), JsValue> {
        self.check_time(integer(now_utc)?)?;
        if self.request.funding.leg != "second"
            || self.first_funding.is_some()
            || self.first_path.tip_observation().source != ObservationSource::Electrum
            || evidence_json.len() > 16_002_048
        {
            return Err(invalid());
        }
        let payload = &self.request.first_notice.as_ref().ok_or_else(invalid)?["payload"];
        let point = OutPoint::new(
            payload["txid"]
                .as_str()
                .ok_or_else(invalid)?
                .parse()
                .map_err(|_| invalid())?,
            u32::try_from(purity_wire::uint(&payload["vout"]).map_err(|_| invalid())?)
                .map_err(|_| invalid())?,
        );
        let path = &self.first_path;
        let tip = path.tip_observation();
        let contract = self.agreement.validated().first();
        let evidence: crate::electrum::IndexedOutpoint =
            serde_json::from_str(evidence_json).map_err(|_| invalid())?;
        let (funding, spend) = evidence.confirm(path, point, &contract.htlc.script_pubkey())?;
        if spend.is_some()
            || funding.transaction.is_coinbase()
            || funding.height != integer(height)?
            || funding
                .transaction
                .output
                .get(point.vout as usize)
                .is_none_or(|output| output.value.to_sat() != contract.amount)
        {
            return Err(invalid());
        }
        let work = path
            .accumulated_work_from(funding.height)
            .ok_or_else(invalid)?
            .to_be_bytes();
        let creation = VerifiedInclusion {
            block_hash: funding.block,
            height: funding.height,
            txid: point.txid,
            profile: tip.profile.clone(),
            tip_hash: tip.tip_hash.parse().map_err(|_| invalid())?,
            tip_height: tip.height,
            tip_chainwork: tip.chainwork.clone(),
            confirmations: funding.confirmations,
        };
        self.record_first_funding(point, creation, work)?;
        self.first_funding_witness = Some(funding.transaction.compute_wtxid());
        Ok(())
    }

    pub fn recheck_electrum_funding(
        &self,
        evidence_json: &str,
        now_utc: &str,
    ) -> Result<(), JsValue> {
        self.check_time(integer(now_utc)?)?;
        if evidence_json.len() > 32_000_000 {
            return Err(invalid());
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Current {
            inputs: Vec<crate::electrum::IndexedOutpoint>,
            first_funding: Option<crate::electrum::IndexedOutpoint>,
        }
        let current: Current = serde_json::from_str(evidence_json).map_err(|_| invalid())?;
        if current.inputs.len() != self.plan.prevouts.len()
            || current.inputs.len() != self.electrum_inputs.len()
            || current.first_funding.is_some() != self.first_funding_witness.is_some()
        {
            return Err(invalid());
        }
        let path = if self.request.funding.leg == "first" {
            &self.first_path
        } else {
            &self.second_path
        };
        for (i, input) in current.inputs.into_iter().enumerate() {
            let point = self.plan.tx.input[i].previous_output;
            let (funding, spend) =
                input.confirm(path, point, &self.plan.prevouts[i].script_pubkey)?;
            if spend.is_some()
                || (
                    funding.transaction.compute_wtxid(),
                    funding.height,
                    funding.block,
                ) != self.electrum_inputs[i]
                || funding.transaction.output.get(point.vout as usize) != self.plan.prevouts.get(i)
            {
                return Err(invalid());
            }
        }
        if let Some(input) = current.first_funding {
            let expected = self.first_funding.as_ref().ok_or_else(invalid)?;
            let point = OutPoint::new(
                expected["txid"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .parse()
                    .map_err(|_| invalid())?,
                u32::try_from(purity_wire::uint(&expected["vout"]).map_err(|_| invalid())?)
                    .map_err(|_| invalid())?,
            );
            let contract = self.agreement.validated().first();
            let (funding, spend) =
                input.confirm(&self.first_path, point, &contract.htlc.script_pubkey())?;
            if spend.is_some()
                || Some(funding.transaction.compute_wtxid()) != self.first_funding_witness
                || funding.height
                    != purity_wire::uint(&expected["height"]).map_err(|_| invalid())?
                || funding.block.to_string() != expected["block_hash"]
            {
                return Err(invalid());
            }
        }
        Ok(())
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        let expires = self.check_time(integer(now_utc)?)?;
        if self.inputs.len() != self.plan.tx.input.len()
            || self.request.funding.leg == "second" && self.first_funding.is_none()
        {
            return Err(invalid());
        }
        let leg = if self.request.funding.leg == "first" {
            self.agreement.validated().first()
        } else {
            self.agreement.validated().second()
        };
        let tip = |path: &RegtestHeaderPath| {
            let t = path.tip_observation();
            json!({"chain_profile":t.profile,"tip_hash":t.tip_hash,"height":t.height.to_string(),"mtp":t.mtp.to_string(),"chainwork":t.chainwork,"observed_at_utc":t.observed_at_utc.to_string()})
        };
        Ok(json!({"decision":"passes_declared_fixed_path_funding_assumptions","trade_id":self.agreement.validated().trade_id(),
            "agreement_id":self.agreement.validated().agreement_id(),"leg":self.request.funding.leg,"chain_profile":leg.chain_profile,
            "txid":self.signed.compute_txid().to_string(),"wtxid":self.signed.compute_wtxid().to_string(),"fee_sat":(self.plan.prevouts.iter().map(|output| output.value.to_sat()).sum::<u64>() - self.signed.output.iter().map(|output| output.value.to_sat()).sum::<u64>()).to_string(),"vsize":self.signed.vsize().to_string(),"inputs":self.inputs,
            "first":tip(&self.first_path),"second":tip(&self.second_path),"first_funding":self.first_funding,"policy":self.request.policy,
            "checked_at_utc":now_utc,"expires_at_utc":expires.to_string(),"mempool_status":"unknown","utxo_status":"unknown",
            "funds_authorized":false,"broadcast_authorized":false}).to_string())
    }
}

pub(super) fn historical_review_with_agreements(
    context_json: &str,
    request_json: &str,
    local_author: &str,
    value: &Value,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<(), JsValue> {
    use crate::recovery_authorization::{fields, hash, number};
    fields(
        value,
        &[
            "decision",
            "trade_id",
            "agreement_id",
            "leg",
            "chain_profile",
            "txid",
            "wtxid",
            "fee_sat",
            "vsize",
            "inputs",
            "first",
            "second",
            "first_funding",
            "policy",
            "checked_at_utc",
            "expires_at_utc",
            "mempool_status",
            "utxo_status",
            "funds_authorized",
            "broadcast_authorized",
        ],
    )?;
    let mut context: Context = decode(context_json)?;
    let request: Request = decode(request_json)?;
    let now = number(&value["checked_at_utc"])?;
    if now < integer(&context.now_utc)? {
        return Err(invalid());
    }
    context.now_utc = now.to_string();
    let agreement = context.agreement_with(agreements)?;
    check_local_request(&request, &agreement, local_author)?;
    let (plan, signed) = verified_candidate(&context, &request, &agreement)?;
    let terms = agreement.validated();
    let first = request.funding.leg == "first";
    let leg = if first { terms.first() } else { terms.second() };
    let total = plan
        .prevouts
        .iter()
        .try_fold(0u64, |n, p| n.checked_add(p.value.to_sat()))
        .ok_or_else(invalid)?;
    let outputs = signed
        .output
        .iter()
        .try_fold(0u64, |n, p| n.checked_add(p.value.to_sat()))
        .ok_or_else(invalid)?;
    let fee = total.checked_sub(outputs).ok_or_else(invalid)?;
    if value["decision"] != "passes_declared_fixed_path_funding_assumptions"
        || value["trade_id"] != terms.trade_id()
        || value["agreement_id"] != terms.agreement_id()
        || value["leg"] != request.funding.leg
        || value["chain_profile"] != leg.chain_profile
        || value["txid"] != signed.compute_txid().to_string()
        || value["wtxid"] != signed.compute_wtxid().to_string()
        || number(&value["fee_sat"])? != fee
        || number(&value["vsize"])? != signed.vsize() as u64
        || value["policy"] != serde_json::to_value(&request.policy).map_err(|_| invalid())?
        || value["mempool_status"] != "unknown"
        || value["utxo_status"] != "unknown"
        || value["funds_authorized"] != false
        || value["broadcast_authorized"] != false
    {
        return Err(invalid());
    }
    terms
        .check_funding_utc_headroom(now, request.policy.min_refund_headroom_seconds)
        .map_err(|_| invalid())?;
    let capability = ObservedChainCapabilities {
        confirmed_scan: true,
        mempool_query: false,
        full_rbf: false,
    };
    terms
        .check_funding_backend_capabilities(capability, capability)
        .map_err(|_| invalid())?;
    let mut expiry = (if first {
        terms.first_funding_utc()
    } else {
        terms.second_funding_utc()
    })
    .checked_sub(1)
    .ok_or_else(invalid)?;
    for (name, expected) in [
        ("first", &terms.first().chain_profile),
        ("second", &terms.second().chain_profile),
    ] {
        let tip = &value[name];
        fields(
            tip,
            &[
                "chain_profile",
                "tip_hash",
                "height",
                "mtp",
                "chainwork",
                "observed_at_utc",
            ],
        )?;
        hash(&tip["tip_hash"])?;
        hash(&tip["chainwork"])?;
        number(&tip["mtp"])?;
        let observed = number(&tip["observed_at_utc"])?;
        if tip["chain_profile"] != *expected
            || number(&tip["height"])? == 0
            || observed > now
            || now - observed > request.policy.max_tip_age_seconds
        {
            return Err(invalid());
        }
        expiry = expiry.min(
            observed
                .checked_add(request.policy.max_tip_age_seconds)
                .ok_or_else(invalid)?,
        );
    }
    terms
        .check_funding_mtp_headroom(
            number(&value["first"]["mtp"])?,
            number(&value["second"]["mtp"])?,
        )
        .map_err(|_| invalid())?;
    for ready in [
        &request.funding.initiator_ready,
        &request.funding.participant_ready,
    ] {
        expiry = expiry.min(
            number(&ready["expires_at"])?
                .checked_sub(1)
                .ok_or_else(invalid)?,
        );
        for point in ready["payload"]["observation_start"]
            .as_array()
            .ok_or_else(invalid)?
        {
            let tip = if point["chain_profile"] == terms.first().chain_profile {
                &value["first"]
            } else {
                &value["second"]
            };
            let height = number(&point["height"])?;
            if height > number(&tip["height"])?
                || height == number(&tip["height"])? && point["block_hash"] != tip["tip_hash"]
            {
                return Err(invalid());
            }
        }
    }
    if number(&value["expires_at_utc"])? != expiry || now > expiry {
        return Err(invalid());
    }
    let intended = &value[if first { "first" } else { "second" }];
    let opposite = &value[if first { "second" } else { "first" }];
    let input_expiry = number(&intended["observed_at_utc"])?
        .min(number(&opposite["observed_at_utc"])?)
        .checked_add(request.policy.max_tip_age_seconds)
        .ok_or_else(invalid)?;
    let inputs = value["inputs"].as_array().ok_or_else(invalid)?;
    if inputs.len() != plan.prevouts.len() {
        return Err(invalid());
    }
    for (proof, (input, prevout)) in inputs.iter().zip(plan.tx.input.iter().zip(&plan.prevouts)) {
        fields(
            proof,
            &[
                "network",
                "source",
                "outpoint_txid",
                "outpoint_vout",
                "amount_sat",
                "script_pubkey",
                "intended_profile",
                "opposite_profile",
                "intended_tip",
                "opposite_tip",
                "root_txid",
                "root_height",
                "intended_root_block",
                "opposite_root_block",
                "intended_root_depth",
                "opposite_root_depth",
                "checked_at_utc",
                "expires_at_utc",
                "utxo_status",
                "funds_authorized",
            ],
        )?;
        for key in [
            "outpoint_txid",
            "root_txid",
            "intended_root_block",
            "opposite_root_block",
        ] {
            hash(&proof[key])?;
        }
        let height = number(&proof["root_height"])?;
        let at = number(&proof["checked_at_utc"])?;
        if proof["network"] != "regtest"
            || !matches!(
                proof["source"].as_str(),
                Some("browser_header_proof" | "electrum")
            )
            || proof["source"] != inputs[0]["source"]
            || proof["outpoint_txid"] != input.previous_output.txid.to_string()
            || number(&proof["outpoint_vout"])? != u64::from(input.previous_output.vout)
            || number(&proof["amount_sat"])? != prevout.value.to_sat()
            || proof["script_pubkey"] != hex::encode(prevout.script_pubkey.as_bytes())
            || proof["intended_profile"] != intended["chain_profile"]
            || proof["opposite_profile"] != opposite["chain_profile"]
            || proof["intended_tip"] != intended["tip_hash"]
            || proof["opposite_tip"] != opposite["tip_hash"]
            || proof["intended_root_block"] == proof["opposite_root_block"]
            || proof["utxo_status"] != "unknown"
            || proof["funds_authorized"] != false
            || height == 0
            || height > number(&intended["height"])?
            || height > number(&opposite["height"])?
            || number(&proof["intended_root_depth"])? != number(&intended["height"])? - height + 1
            || number(&proof["opposite_root_depth"])? != number(&opposite["height"])? - height + 1
            || number(&proof["intended_root_depth"])? < request.policy.min_root_depth
            || number(&proof["opposite_root_depth"])? < request.policy.min_root_depth
            || at > now
            || at < number(&intended["observed_at_utc"])?
            || at < number(&opposite["observed_at_utc"])?
            || number(&proof["expires_at_utc"])? != input_expiry
        {
            return Err(invalid());
        }
    }
    if first {
        if !value["first_funding"].is_null() {
            return Err(invalid());
        }
    } else {
        let observed = &value["first_funding"];
        fields(
            observed,
            &[
                "txid",
                "vout",
                "block_hash",
                "height",
                "confirmations",
                "chainwork_delta",
                "notice_id",
            ],
        )?;
        for key in ["txid", "block_hash", "chainwork_delta", "notice_id"] {
            hash(&observed[key])?;
        }
        let height = number(&observed["height"])?;
        let tip_height = number(&value["first"]["height"])?;
        let vout = number(&observed["vout"])?;
        if height == 0
            || height > tip_height
            || number(&observed["confirmations"])? != tip_height - height + 1
            || vout != 0
            || height == tip_height && observed["block_hash"] != value["first"]["tip_hash"]
        {
            return Err(invalid());
        }
        let work_bytes: [u8; 32] =
            hex::decode(observed["chainwork_delta"].as_str().ok_or_else(invalid)?)
                .map_err(|_| invalid())?
                .try_into()
                .map_err(|_| invalid())?;
        let tip_work: [u8; 32] =
            hex::decode(value["first"]["chainwork"].as_str().ok_or_else(invalid)?)
                .map_err(|_| invalid())?
                .try_into()
                .map_err(|_| invalid())?;
        let work = Work::from_be_bytes(work_bytes);
        let mut minimum = [0; 32];
        minimum[24..].copy_from_slice(&request.policy.min_first_chainwork_delta.to_be_bytes());
        terms
            .check_first_funding_confirmations(
                request
                    .policy
                    .min_first_confirmations
                    .max(terms.first_min_confirmations()),
                number(&observed["confirmations"])?,
            )
            .map_err(|_| invalid())?;
        terms
            .check_first_funding_chainwork(work)
            .map_err(|_| invalid())?;
        if work < Work::from_be_bytes(minimum) || work > Work::from_be_bytes(tip_work) {
            return Err(invalid());
        }
        let notice = request.first_notice.as_ref().ok_or_else(invalid)?;
        if notice["payload"]["ready_events"]
            != json!([
                request.funding.initiator_ready,
                request.funding.participant_ready
            ])
        {
            return Err(invalid());
        }
        let point = OutPoint::new(
            observed["txid"]
                .as_str()
                .ok_or_else(invalid)?
                .parse()
                .map_err(|_| invalid())?,
            vout as u32,
        );
        if observed["notice_id"] != notice_binding(&context, &agreement, notice, "first", point)? {
            return Err(invalid());
        }
    }
    Ok(())
}
