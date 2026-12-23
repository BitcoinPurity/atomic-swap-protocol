use crate::{
    chain::{bounded_output_total, bytes, electrum_path},
    electrum::IndexedScriptTransaction,
    swap::integer,
};
use bitcoin::{
    consensus::{deserialize, serialize},
    OutPoint, Transaction, Txid, Wtxid,
};
use purity_chain_backends::RegtestHeaderPath;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser recovery candidate observation")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CandidateRequest {
    action_id: String,
    kind: String,
    txid: String,
    raw_hex: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    start_height: String,
    candidates: Vec<CandidateRequest>,
}

struct Candidate {
    action_id: String,
    kind: String,
    txid: Txid,
    wtxid: Wtxid,
    raw_hex: Zeroizing<String>,
    digest: String,
    status: Option<Value>,
    indexed_script: String,
}

fn transaction(raw: &str) -> Result<Transaction, JsValue> {
    let decoded = bytes(raw, 400_000)?;
    let tx: Transaction = deserialize(&decoded).map_err(|_| invalid())?;
    let inputs: BTreeSet<_> = tx.input.iter().map(|i| i.previous_output).collect();
    if serialize(&tx) != decoded
        || tx.input.is_empty()
        || tx.output.is_empty()
        || inputs.len() != tx.input.len()
        || inputs.contains(&OutPoint::null())
    {
        return Err(invalid());
    }
    bounded_output_total(&tx)?;
    Ok(tx)
}

#[wasm_bindgen]
pub struct BrowserRecoveryCandidateScan {
    path: RegtestHeaderPath,
    start: u64,
    max_age: u64,
    candidates: Vec<Candidate>,
    pool_seen: BTreeSet<Txid>,
}

#[wasm_bindgen]
impl BrowserRecoveryCandidateScan {
    #[wasm_bindgen(constructor)]
    pub fn new(
        profile: &str,
        evidence: &str,
        now: &str,
        age: &str,
        request: &str,
    ) -> Result<Self, JsValue> {
        let value = purity_wire::parse_local_strict(request.as_bytes()).map_err(|_| invalid())?;
        let request: Request = serde_json::from_value(value).map_err(|_| invalid())?;
        let (_, path) = electrum_path(profile, evidence, now, age)?;
        let start = integer(&request.start_height)?;
        if start == 0 || start > path.tip_observation().height || request.candidates.len() > 1024 {
            return Err(invalid());
        }
        let mut candidates = Vec::new();
        let mut seen = BTreeSet::new();
        for c in request.candidates {
            let prefix = match c.kind.as_str() {
                "BROADCAST_FUNDING" => "funding",
                "BROADCAST_REDEEM" => "redeem",
                "BROADCAST_SECOND_REDEEM" => "second-redeem",
                "BROADCAST_CANCEL" => "cancel",
                "BROADCAST_CPFP" => "cpfp",
                "BROADCAST_REFUND" => "refund",
                _ => return Err(invalid()),
            };
            let tx = transaction(&c.raw_hex)?;
            let txid = tx.compute_txid();
            if c.txid != txid.to_string()
                || c.action_id != format!("{prefix}:{txid}")
                || !seen.insert(txid)
            {
                return Err(invalid());
            }
            let payload = json!({"type":c.kind,"txid":c.txid,"raw_hex":c.raw_hex});
            let canonical =
                Zeroizing::new(purity_wire::canonical(&payload).map_err(|_| invalid())?);
            let digest = hex::encode(purity_wire::tagged(
                "Purity/LocalRecoveryCandidate/v1",
                &canonical,
            ));
            let indexed_script = tx
                .output
                .iter()
                .find(|output| {
                    !output.script_pubkey.is_empty()
                        && !output.script_pubkey.is_op_return()
                        && output.script_pubkey.len() <= 10_000
                })
                .map(|output| hex::encode(output.script_pubkey.as_bytes()))
                .ok_or_else(invalid)?;
            candidates.push(Candidate {
                action_id: c.action_id,
                kind: c.kind,
                txid,
                wtxid: tx.compute_wtxid(),
                raw_hex: Zeroizing::new(c.raw_hex),
                digest,
                status: None,
                indexed_script,
            });
        }
        Ok(Self {
            path,
            start,
            max_age: integer(age)?,
            candidates,
            pool_seen: BTreeSet::new(),
        })
    }

    pub fn indexed_requests(&self) -> String {
        let requests: Vec<_> = self
            .candidates
            .iter()
            .map(
                |candidate| json!({"txid":candidate.txid,"script_pubkey":candidate.indexed_script}),
            )
            .collect();
        json!(requests).to_string()
    }

    pub fn observe_indexed(&mut self, observation: &str) -> Result<(), JsValue> {
        if observation.len() > 802_048 {
            return Err(invalid());
        }
        let indexed: IndexedScriptTransaction =
            serde_json::from_str(observation).map_err(|_| invalid())?;
        let candidate = self
            .candidates
            .iter_mut()
            .find(|c| c.txid == indexed.txid)
            .ok_or_else(invalid)?;
        if candidate.status.is_some() {
            return Err(invalid());
        }
        candidate.status = Some(indexed.candidate_status(
            &self.path,
            &candidate.indexed_script,
            &candidate.raw_hex,
            self.start,
        )?);
        Ok(())
    }

    pub fn observe_mempool(
        &mut self,
        txid: &str,
        wtxid: &str,
        raw_hex: &str,
    ) -> Result<(), JsValue> {
        if self.pool_seen.len() >= 10_000 {
            return Err(invalid());
        }
        let tx = transaction(raw_hex)?;
        let id = tx.compute_txid();
        if id.to_string() != txid
            || tx.compute_wtxid().to_string() != wtxid
            || self.pool_seen.contains(&id)
        {
            return Err(invalid());
        }
        if self.candidates.iter().any(|candidate| {
            candidate.txid == id
                && (*candidate.raw_hex != raw_hex
                    || candidate
                        .status
                        .as_ref()
                        .is_none_or(|status| status["state"] != "local_mempool_hint"))
        }) {
            return Err(invalid());
        }
        self.pool_seen.insert(id);
        Ok(())
    }

    pub fn finish(&self, now: &str) -> Result<String, JsValue> {
        let now = integer(now)?;
        let tip = self.path.tip_observation();
        if !tip.is_fresh(now, self.max_age)
            || self
                .candidates
                .iter()
                .any(|candidate| candidate.status.is_none())
        {
            return Err(invalid());
        }
        let expires = tip
            .observed_at_utc
            .checked_add(self.max_age)
            .ok_or_else(invalid)?;
        let candidates:Vec<_>=self.candidates.iter().map(|c|json!({"action_id":c.action_id,"kind":c.kind,"txid":c.txid.to_string(),"wtxid":c.wtxid.to_string(),"candidate_digest":c.digest,"status":c.status})).collect();
        Ok(json!({"format":"purity-browser-recovery-candidates-v1","profile":tip.profile,"start_height":self.start.to_string(),"tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),"tip_mtp":tip.mtp.to_string(),"tip_chainwork":tip.chainwork,"observed_at_utc":tip.observed_at_utc.to_string(),"checked_at_utc":now.to_string(),"expires_at_utc":expires.to_string(),"candidates":candidates,"pool_transactions_supplied":self.pool_seen.len().to_string(),"pool_completeness":"caller_must_verify","utxo_status":"unknown","funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false}).to_string())
    }
}
