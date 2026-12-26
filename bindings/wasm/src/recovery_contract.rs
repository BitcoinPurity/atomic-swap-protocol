use crate::{
    chain::{bounded_output_total, electrum_path},
    electrum::{indexed_script_matches, IndexedOutpoint, RegtestElectrumTip},
    funding::{validate_frozen_browser_funding, verify_frozen_witness_variant},
    recovery_keys::browser_recovery_key_commitment,
    risk::notice_binding,
    script_scan::render_script_matches,
    swap::integer,
    transactions::{decode, transaction, Context},
};
use bitcoin::{
    consensus::serialize,
    hashes::{sha256, Hash},
    Amount, OutPoint, Transaction, TxOut, Txid,
};
use purity_chain_backends::{ObservationSource, RegtestHeaderPath};
use purity_swap::{SignedAgreement, ValidatedLeg};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeSet, str::FromStr};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser recovery contract observation")
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Binding {
    #[serde(rename = "frozen")]
    Frozen {
        request_json: String,
        frozen_at_utc: String,
    },
    #[serde(rename = "notice")]
    Notice { leg: String, event: Value },
}

struct BoundContract {
    agreement: SignedAgreement,
    name: String,
    point: OutPoint,
    binding_type: &'static str,
    notice_id: Option<String>,
    frozen: Option<(String, String)>,
}

fn bind(
    context_json: &str,
    actor: &str,
    binding_json: &str,
    now_utc: &str,
) -> Result<BoundContract, JsValue> {
    let now = integer(now_utc)?;
    let _: Value = decode(&browser_recovery_key_commitment(context_json, actor)?)?;
    let mut context: Context = decode(context_json)?;
    let agreement = context.agreement()?;
    if now < integer(&context.now_utc)? {
        return Err(invalid());
    }
    let (name, point, binding_type, notice_id, frozen) = match decode::<Binding>(binding_json)? {
        Binding::Frozen {
            request_json,
            frozen_at_utc,
        } => {
            if integer(&frozen_at_utc)? > now {
                return Err(invalid());
            }
            let frozen: Value = decode(&validate_frozen_browser_funding(
                context_json,
                &request_json,
                actor,
                &frozen_at_utc,
            )?)?;
            let name = frozen["leg"].as_str().ok_or_else(invalid)?.to_owned();
            let point = OutPoint::new(
                Txid::from_str(frozen["txid"].as_str().ok_or_else(invalid)?)
                    .map_err(|_| invalid())?,
                0,
            );
            (
                name,
                point,
                "frozen",
                None,
                Some((request_json, frozen_at_utc)),
            )
        }
        Binding::Notice { leg, event } => {
            let txid = event["payload"]["txid"].as_str().ok_or_else(invalid)?;
            if txid.len() != 64
                || !txid
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(invalid());
            }
            let vout = purity_wire::uint(&event["payload"]["vout"]).map_err(|_| invalid())?;
            let point = OutPoint::new(
                Txid::from_str(txid).map_err(|_| invalid())?,
                vout.try_into().map_err(|_| invalid())?,
            );
            if !matches!(leg.as_str(), "first" | "second") {
                return Err(invalid());
            }
            // Historical signed notices can arrive after the immutable agreement context timestamp.
            context.now_utc = now_utc.into();
            let id = notice_binding(&context, &agreement, &event, &leg, point)?;
            (leg, point, "notice", Some(id), None)
        }
    };
    Ok(BoundContract {
        agreement,
        name,
        point,
        binding_type,
        notice_id,
        frozen,
    })
}

#[wasm_bindgen]
pub fn validate_browser_recovery_binding(
    context_json: &str,
    actor: &str,
    binding_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let b = bind(context_json, actor, binding_json, now_utc)?;
    let terms = b.agreement.validated();
    let leg = if b.name == "first" {
        terms.first()
    } else {
        terms.second()
    };
    Ok(json!({"format":"purity-browser-recovery-binding-v1", "trade_id":terms.trade_id(),
        "agreement_id":terms.agreement_id(),"local_author_pubkey":actor,"leg":b.name,
        "chain_profile":leg.chain_profile,"script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()),
        "outpoint_txid":b.point.txid.to_string(),"outpoint_vout":b.point.vout.to_string(),
        "binding_type":b.binding_type,"notice_event_id":b.notice_id,
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false}).to_string())
}

pub(super) fn observe_electrum_recovery_contract(
    context: &str,
    actor: &str,
    binding: &str,
    proof_json: &str,
    now: &str,
) -> Result<(Value, RegtestHeaderPath, String, Option<u64>), JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct History {
        format: String,
        tip: RegtestElectrumTip,
        script_pubkey: String,
        from_height: String,
        next_height: String,
        transactions: Value,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Proof {
        profile: String,
        evidence: Value,
        max_age: String,
        start_height: String,
        history: History,
        outpoint: IndexedOutpoint,
    }
    if proof_json.len() > 24_100_000 {
        return Err(invalid());
    }
    let proof: Proof = serde_json::from_str(proof_json).map_err(|_| invalid())?;
    let (_, path) = electrum_path(
        &proof.profile,
        &proof.evidence.to_string(),
        now,
        &proof.max_age,
    )?;
    let tip = path.tip_observation();
    let bound = bind(context, actor, binding, now)?;
    let terms = bound.agreement.validated();
    let leg = if bound.name == "first" {
        terms.first()
    } else {
        terms.second()
    };
    let script = leg.htlc.script_pubkey();
    let start = integer(&proof.start_height)?;
    if tip.source != ObservationSource::Electrum
        || tip.profile != leg.chain_profile
        || proof.history.format != "regtest-electrum-script-history-v1"
        || proof.history.script_pubkey != hex::encode(script.as_bytes())
        || proof.history.from_height != proof.start_height
        || integer(&proof.history.next_height)? != tip.height + 1
    {
        return Err(invalid());
    }
    proof.history.tip.check(&path)?;
    let matches = indexed_script_matches(
        script.as_bytes(),
        start,
        tip.height,
        &proof.history.transactions.to_string(),
        |height, hash, _, merkle| {
            merkle.is_none()
                && path
                    .block_hash_at(height)
                    .is_none_or(|expected| expected == hash)
        },
    )?;
    let found = matches.iter().find(|value| value.outpoint == bound.point);
    if matches
        .iter()
        .any(|match_| match_.outpoint != bound.point && match_.output.value.to_sat() == leg.amount)
        || found.is_some_and(|found| found.coinbase || found.output.value.to_sat() != leg.amount)
    {
        return Err(invalid());
    }
    let signed = if let Some((request, at)) = &bound.frozen {
        let frozen: Value = decode(&validate_frozen_browser_funding(
            context, request, actor, at,
        )?)?;
        Some(transaction(
            frozen["signed_tx_hex"].as_str().ok_or_else(invalid)?,
        )?)
    } else {
        None
    };
    let prevout = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: script,
    };
    let spend_mtp = proof.outpoint.confirmed_spend_mtp(&path)?;
    let indexed = if let (Some((request, at)), Some(signed)) = (&bound.frozen, signed.as_ref()) {
        let indexed = proof.outpoint.observe_frozen(&path, signed, &prevout)?;
        if let Some(funding) = &indexed.funding {
            verify_frozen_witness_variant(context, request, at, signed, &funding.transaction)?;
        }
        indexed
    } else {
        proof
            .outpoint
            .observe_contract(&path, bound.point, &prevout, None)?
    };
    let mut match_json = Value::Null;
    let mut spend = Value::Null;
    let status = if let Some(found) = found {
        let funding = indexed.funding.ok_or_else(invalid)?;
        if funding.height != found.height
            || funding.block != found.block
            || funding.transaction.compute_wtxid() != found.wtxid
        {
            return Err(invalid());
        }
        match_json = render_script_matches(std::slice::from_ref(found), tip.height, true)
            .pop()
            .ok_or_else(invalid)?;
        spend = match_json
            .as_object_mut()
            .ok_or_else(invalid)?
            .remove("spend")
            .ok_or_else(invalid)?;
        match (&found.spend, indexed.spend) {
            (None, None) => "confirmed_no_confirmed_spend",
            (Some(row), Some((spender, parent)))
                if spender.height == row.height
                    && spender.block == row.block
                    && spender.transaction.compute_txid() == row.txid
                    && spender.transaction.compute_wtxid() == row.wtxid =>
            {
                spend["parent_mtp"] = json!(parent.to_string());
                let semantics = spend_semantics(
                    &spender.transaction,
                    bound.point,
                    leg,
                    &terms.terms()["secret_hash"],
                    parent,
                );
                for (key, value) in semantics.as_object().ok_or_else(invalid)? {
                    if key != "refund_mature" {
                        spend[key] = value.clone();
                    }
                }
                "confirmed_spent"
            }
            _ => return Err(invalid()),
        }
    } else if indexed.funding.is_none() && indexed.spend.is_none() {
        "not_observed"
    } else {
        return Err(invalid());
    };
    let expires = tip
        .observed_at_utc
        .checked_add(integer(&proof.max_age)?)
        .ok_or_else(invalid)?;
    let observation = json!({"format":"purity-browser-recovery-contract-v1","profile":tip.profile,"network":"regtest","source":"electrum",
        "start_height":proof.start_height,"tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),"tip_chainwork":tip.chainwork,
        "observed_at_utc":tip.observed_at_utc.to_string(),"checked_at_utc":now,"expires_at_utc":expires.to_string(),
        "funding":match_json,"mempool_status":"unknown","utxo_status":"unknown","funds_authorized":false,
        "trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"accept_event_id":bound.agreement.accept_event_id(),
        "local_author_pubkey":actor,"leg":bound.name,"outpoint_txid":bound.point.txid,"outpoint_vout":bound.point.vout.to_string(),
        "binding_type":bound.binding_type,"notice_event_id":bound.notice_id,"status":status,"spend":spend,
        "broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false});
    Ok((observation, path, proof.profile, spend_mtp))
}

pub(super) fn spend_semantics(
    tx: &Transaction,
    point: OutPoint,
    leg: &ValidatedLeg,
    secret_hash: &Value,
    mtp: u64,
) -> Value {
    let output = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    let refund = leg
        .htlc
        .verify_signed_spend(tx, point, &output, true)
        .is_ok();
    let redeem = leg
        .htlc
        .verify_signed_spend(tx, point, &output, false)
        .is_ok();
    let mature = leg.htlc.refund_available(mtp);
    let agreed = (redeem || refund && mature)
        && tx.output.first().is_some_and(|paid| {
            paid.script_pubkey
                == if refund {
                    leg.refund_script.clone()
                } else {
                    leg.payout_script.clone()
                }
                && paid.value.to_sat() >= leg.min_net_amount
                && leg
                    .amount
                    .checked_sub(paid.value.to_sat())
                    .is_some_and(|fee| fee > 0 && fee <= leg.fee_cap)
        });
    let secret_public = tx
        .input
        .iter()
        .filter(|i| i.previous_output == point)
        .any(|i| {
            i.witness.iter().any(|item| {
                item.len() == 32 && sha256::Hash::hash(item).to_string() == *secret_hash
            })
        });
    json!({"branch":if refund {"refund"} else if redeem {"redeem"} else {"unknown"},
        "agreed_payment":agreed,"secret_publicly_observed":secret_public,"refund_mature":mature})
}

#[wasm_bindgen]
pub struct BrowserRecoveryPoolScan {
    binding: BoundContract,
    observation: Value,
    mtp: u64,
    seen: BTreeSet<Txid>,
    funding: Value,
    spend: Value,
    failed: bool,
    supplied_bytes: usize,
}

#[wasm_bindgen]
impl BrowserRecoveryPoolScan {
    pub fn from_electrum(
        context: &str,
        actor: &str,
        binding: &str,
        proof: &str,
        now: &str,
    ) -> Result<Self, JsValue> {
        let (observation, path, _, _) =
            observe_electrum_recovery_contract(context, actor, binding, proof, now)?;
        Ok(Self {
            binding: bind(context, actor, binding, now)?,
            observation,
            mtp: path.tip_observation().mtp,
            seen: BTreeSet::new(),
            funding: Value::Null,
            spend: Value::Null,
            failed: false,
            supplied_bytes: 0,
        })
    }

    pub fn confirmed_observation(&self) -> String {
        self.observation.to_string()
    }

    pub fn observe_mempool(
        &mut self,
        txid: &str,
        wtxid: &str,
        raw_hex: &str,
    ) -> Result<(), JsValue> {
        let result = self.observe(txid, wtxid, raw_hex);
        if result.is_err() {
            self.failed = true;
        }
        result
    }

    pub fn finish(&self, now: &str) -> Result<String, JsValue> {
        let now = integer(now)?;
        if self.failed
            || now
                < purity_wire::uint(&self.observation["checked_at_utc"]).map_err(|_| invalid())?
            || now
                > purity_wire::uint(&self.observation["expires_at_utc"]).map_err(|_| invalid())?
        {
            return Err(invalid());
        }
        let mut result = self.observation.clone();
        for key in ["status", "funding", "spend"] {
            result.as_object_mut().ok_or_else(invalid)?.remove(key);
        }
        result["format"] = json!("purity-browser-recovery-pool-v1");
        result["tip_mtp"] = json!(self.mtp.to_string());
        result["checked_at_utc"] = json!(now.to_string());
        result["pool_transactions_supplied"] = json!(self.seen.len().to_string());
        result["pool_completeness"] = json!("caller_must_verify");
        result["mempool_admission"] = json!("unverified_node_hint");
        result["funding"] = self.funding.clone();
        result["spend"] = self.spend.clone();
        Ok(result.to_string())
    }
}

impl BrowserRecoveryPoolScan {
    fn observe(&mut self, txid: &str, wtxid: &str, raw_hex: &str) -> Result<(), JsValue> {
        if self.failed
            || self.seen.len() >= 10_000
            || raw_hex.len() > 800000
            || self.supplied_bytes + raw_hex.len() > 16_000_000
        {
            return Err(invalid());
        }
        let tx = transaction(raw_hex)?;
        bounded_output_total(&tx)?;
        let id = tx.compute_txid();
        let inputs: BTreeSet<_> = tx.input.iter().map(|i| i.previous_output).collect();
        if hex::encode(serialize(&tx)) != raw_hex
            || id.to_string() != txid
            || tx.compute_wtxid().to_string() != wtxid
            || tx.input.is_empty()
            || tx.output.is_empty()
            || inputs.len() != tx.input.len()
            || inputs.contains(&OutPoint::null())
            || self.seen.contains(&id)
            || self.observation["funding"]["txid"] == txid
            || self.observation["spend"]["txid"] == txid
        {
            return Err(invalid());
        }
        let terms = self.binding.agreement.validated();
        let leg = if self.binding.name == "first" {
            terms.first()
        } else {
            terms.second()
        };
        let point = self.binding.point;
        for (index, output) in tx.output.iter().enumerate() {
            if output.script_pubkey == leg.htlc.script_pubkey()
                && output.value.to_sat() == leg.amount
                && (id != point.txid || index as u64 != u64::from(point.vout))
            {
                return Err(invalid());
            }
        }
        let funding = if id == point.txid {
            let output = tx.output.get(point.vout as usize).ok_or_else(invalid)?;
            if output.value.to_sat() != leg.amount
                || output.script_pubkey != leg.htlc.script_pubkey()
            {
                return Err(invalid());
            }
            json!({"txid":txid,"wtxid":wtxid})
        } else {
            Value::Null
        };
        let spend = if inputs.contains(&point) {
            if !self.spend.is_null() || !self.observation["spend"].is_null() {
                return Err(invalid());
            }
            let mut value =
                spend_semantics(&tx, point, leg, &terms.terms()["secret_hash"], self.mtp);
            value["txid"] = json!(txid);
            value["wtxid"] = json!(wtxid);
            value
        } else {
            Value::Null
        };
        self.seen.insert(id);
        self.supplied_bytes += raw_hex.len();
        if !funding.is_null() {
            self.funding = funding;
        }
        if !spend.is_null() {
            self.spend = spend;
        }
        Ok(())
    }
}
