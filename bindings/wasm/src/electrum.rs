use crate::{
    chain::{bounded_output_total, ElectrumMerkle},
    script_scan::{render_script_matches, Match, Spend},
    swap::integer,
    transactions::transaction,
};
use bitcoin::{BlockHash, OutPoint, Transaction, Txid, Wtxid};
use purity_chain_backends::{
    ObservationSource, RegtestHeaderPath, TipObservation, VerifiedInclusion, VerifiedOutpointScan,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    txid: Txid,
    height: String,
    block_hash: BlockHash,
    tx_hex: String,
    merkle: Option<ElectrumMerkle>,
}

fn bad_position() -> JsValue {
    JsValue::from_str("invalid Electrum regtest position")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RegtestElectrumTip {
    hash: BlockHash,
    height: String,
    mtp: String,
    block_time: String,
    chainwork: String,
    observed_at_utc: String,
}

impl RegtestElectrumTip {
    pub(super) fn local_observation(
        &self,
        profile: &str,
        observed_at_utc: u64,
    ) -> Result<TipObservation, JsValue> {
        integer(&self.observed_at_utc)?;
        let mtp = integer(&self.mtp)?;
        let block_time = integer(&self.block_time)?;
        if mtp > u64::from(u32::MAX) || block_time > u64::from(u32::MAX) {
            return Err(bad_position());
        }
        Ok(TipObservation {
            profile: profile.into(),
            tip_hash: self.hash.to_string(),
            height: integer(&self.height)?,
            mtp,
            block_time,
            chainwork: self.chainwork.clone(),
            observed_at_utc,
            source: ObservationSource::Electrum,
        })
    }

    pub(super) fn check(&self, path: &RegtestHeaderPath) -> Result<(), JsValue> {
        let tip = path.tip_observation();
        if !self
            .local_observation(&tip.profile, tip.observed_at_utc)?
            .same_chain_state(tip)
        {
            return Err(bad_position());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", deny_unknown_fields)]
enum IndexedLocation {
    Confirmed {
        block_hash: BlockHash,
        height: String,
        confirmations: String,
    },
    Mempool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexedTransaction {
    txid: Txid,
    wtxid: Wtxid,
    tx_hex: String,
    location: IndexedLocation,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct IndexedScriptTransaction {
    format: String,
    tip: RegtestElectrumTip,
    script_pubkey: String,
    pub(super) txid: Txid,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    transaction: Option<IndexedTransaction>,
}

impl IndexedScriptTransaction {
    pub(super) fn candidate_status(
        self,
        path: &RegtestHeaderPath,
        script: &str,
        raw: &str,
        start: u64,
    ) -> Result<Value, JsValue> {
        if self.format != "regtest-electrum-script-transaction-v1" || self.script_pubkey != script {
            return Err(bad_position());
        }
        self.tip.check(path)?;
        let Some(indexed) = self.transaction else {
            return Ok(json!({"state":"not_observed"}));
        };
        if indexed.txid != self.txid || indexed.tx_hex != raw {
            return Err(bad_position());
        }
        if matches!(indexed.location, IndexedLocation::Mempool) {
            indexed.decoded()?;
            return Ok(json!({"state":"local_mempool_hint"}));
        }
        let confirmed = indexed.confirmed(path)?;
        if confirmed.height < start {
            return Err(bad_position());
        }
        Ok(
            json!({"state":"confirmed","block_hash":confirmed.block,"height":confirmed.height.to_string(),
            "confirmations":confirmed.confirmations.to_string()}),
        )
    }
}

pub(super) struct IndexedConfirmed {
    pub transaction: Transaction,
    pub block: BlockHash,
    pub height: u64,
    pub confirmations: u64,
}

impl IndexedConfirmed {
    pub(super) fn transaction_description(&self, tip: &TipObservation, work: [u8; 32]) -> Value {
        let outputs: Vec<_> = self.transaction.output.iter().enumerate().map(|(vout, output)| json!({
            "vout":vout.to_string(),"amount_sat":output.value.to_sat().to_string(),"script_pubkey":hex::encode(output.script_pubkey.as_bytes())
        })).collect();
        json!({"profile":tip.profile,"txid":self.transaction.compute_txid(),"block_hash":self.block,
            "height":self.height.to_string(),"confirmations":self.confirmations.to_string(),"tip_hash":tip.tip_hash,
            "chainwork_delta":hex::encode(work),"outputs":outputs,"utxo_status":"unknown","funds_authorized":false})
    }
    pub(super) fn unspent_description(
        &self,
        point: OutPoint,
        tip: &TipObservation,
        now: &str,
        expires: &str,
    ) -> Result<Value, JsValue> {
        let output = self
            .transaction
            .output
            .get(point.vout as usize)
            .ok_or_else(bad_position)?;
        Ok(json!({
            "profile":tip.profile,"network":"regtest","source":"electrum","txid":point.txid,
            "vout":point.vout.to_string(),"amount_sat":output.value.to_sat().to_string(),
            "script_pubkey":hex::encode(output.script_pubkey.as_bytes()),"is_coinbase":self.transaction.is_coinbase(),
            "creation_height":self.height.to_string(),"creation_block_hash":self.block,"confirmations":self.confirmations.to_string(),
            "tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),"tip_chainwork":tip.chainwork,
            "observed_at_utc":tip.observed_at_utc.to_string(),"checked_at_utc":now,"expires_at_utc":expires,
            "chain_status":"no_confirmed_spend","spend":null,"mempool_status":"unknown","funds_authorized":false,
        }))
    }
}

#[wasm_bindgen]
pub fn verify_browser_electrum_transaction(
    profile: &str,
    evidence: &str,
    reported: &str,
    txid: &str,
    height: &str,
    now: &str,
    age: &str,
) -> Result<String, JsValue> {
    let (_, path) = crate::chain::electrum_path(profile, evidence, now, age)?;
    let transaction = checked_indexed_transaction(&path, reported, txid, height)?;
    let work = path
        .accumulated_work_from(transaction.height)
        .ok_or_else(bad_position)?;
    Ok(transaction
        .transaction_description(path.tip_observation(), work.to_be_bytes())
        .to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct IndexedTransactionReport {
    format: String,
    tip: RegtestElectrumTip,
    transaction: IndexedTransaction,
}

impl IndexedTransactionReport {
    pub(super) fn confirm(
        self,
        path: &RegtestHeaderPath,
        txid: &str,
        height: &str,
    ) -> Result<IndexedConfirmed, JsValue> {
        crate::chain::bytes(txid, 32)?;
        if path.tip_observation().source != ObservationSource::Electrum
            || self.format != "regtest-electrum-transaction-v1"
            || self.transaction.txid != txid.parse::<Txid>().map_err(|_| bad_position())?
        {
            return Err(bad_position());
        }
        self.tip.check(path)?;
        let transaction = self.transaction.confirmed(path)?;
        if transaction.height != integer(height)?
            || path.block_hash_at(transaction.height) != Some(transaction.block)
        {
            return Err(bad_position());
        }
        Ok(transaction)
    }
}

fn checked_indexed_transaction(
    path: &RegtestHeaderPath,
    reported: &str,
    txid: &str,
    height: &str,
) -> Result<IndexedConfirmed, JsValue> {
    if reported.len() > 8_001_024 {
        return Err(bad_position());
    }
    serde_json::from_str::<IndexedTransactionReport>(reported)
        .map_err(|_| bad_position())?
        .confirm(path, txid, height)
}

#[wasm_bindgen]
pub fn verify_browser_electrum_unspent_output(
    profile: &str,
    evidence: &str,
    now: &str,
    age: &str,
    request_json: &str,
) -> Result<String, JsValue> {
    let (point, tip, confirmed, work) =
        checked_unspent_output(profile, evidence, now, age, request_json)?;
    let expires = tip
        .observed_at_utc
        .checked_add(integer(age)?)
        .ok_or_else(bad_position)?;
    let outpoint = confirmed.unspent_description(point, &tip, now, &expires.to_string())?;
    Ok(
        json!({"transaction":confirmed.transaction_description(&tip,work),"outpoint":outpoint})
            .to_string(),
    )
}

pub(super) fn verified_unspent_outpoint_scan(
    profile: &str,
    evidence: &str,
    now: &str,
    age: &str,
    request: &str,
) -> Result<(VerifiedOutpointScan, [u8; 32]), JsValue> {
    let (point, tip, confirmed, work) =
        checked_unspent_output(profile, evidence, now, age, request)?;
    let creation = VerifiedInclusion {
        block_hash: confirmed.block,
        height: confirmed.height,
        txid: point.txid,
        profile: tip.profile.clone(),
        tip_hash: tip.tip_hash.parse().map_err(|_| bad_position())?,
        tip_height: tip.height,
        tip_chainwork: tip.chainwork.clone(),
        confirmations: confirmed.confirmations,
    };
    let output = confirmed
        .transaction
        .output
        .get(point.vout as usize)
        .ok_or_else(bad_position)?
        .clone();
    Ok((
        VerifiedOutpointScan {
            outpoint: point,
            output,
            creation,
            is_coinbase: confirmed.transaction.is_coinbase(),
            spend: None,
            scanned_through: tip,
        },
        work,
    ))
}

fn checked_unspent_output(
    profile: &str,
    evidence: &str,
    now: &str,
    age: &str,
    request_json: &str,
) -> Result<(OutPoint, TipObservation, IndexedConfirmed, [u8; 32]), JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        txid: Txid,
        vout: String,
        creation_height: String,
        script_pubkey: String,
        outpoint: IndexedOutpoint,
    }
    if request_json.len() > 16_100_000 {
        return Err(bad_position());
    }
    let request: Request = serde_json::from_str(request_json).map_err(|_| bad_position())?;
    let (_, path) = crate::chain::electrum_path(profile, evidence, now, age)?;
    let tip = path.tip_observation();
    if tip.source != ObservationSource::Electrum {
        return Err(bad_position());
    }
    let script =
        bitcoin::ScriptBuf::from_bytes(crate::chain::bytes(&request.script_pubkey, 10_000)?);
    let vout = u32::try_from(integer(&request.vout)?).map_err(|_| bad_position())?;
    let point = OutPoint::new(request.txid, vout);
    let (confirmed, spend) = request.outpoint.confirm(&path, point, &script)?;
    if spend.is_some() || confirmed.height != integer(&request.creation_height)? {
        return Err(bad_position());
    }
    let work = path
        .accumulated_work_from(confirmed.height)
        .ok_or_else(bad_position)?;
    Ok((point, tip.clone(), confirmed, work.to_be_bytes()))
}

#[wasm_bindgen]
pub fn verify_browser_electrum_outpoint(
    profile: &str,
    evidence: &str,
    now: &str,
    age: &str,
    request: &str,
) -> Result<String, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        txid: Txid,
        vout: String,
        height: String,
        creation: Value,
        outpoint: IndexedOutpoint,
    }
    if request.len() > 24_004_096 {
        return Err(bad_position());
    }
    let request: Request = serde_json::from_str(request).map_err(|_| bad_position())?;
    let (_, path) = crate::chain::electrum_path(profile, evidence, now, age)?;
    let confirmed = checked_indexed_transaction(
        &path,
        &request.creation.to_string(),
        &request.txid.to_string(),
        &request.height,
    )?;
    let vout = u32::try_from(integer(&request.vout)?).map_err(|_| bad_position())?;
    let point = OutPoint::new(request.txid, vout);
    let expected = confirmed
        .transaction
        .output
        .get(vout as usize)
        .ok_or_else(bad_position)?;
    let state =
        request
            .outpoint
            .observe_contract(&path, point, expected, Some(&confirmed.transaction))?;
    let funding = state.funding.ok_or_else(bad_position)?;
    if funding.height != confirmed.height || funding.block != confirmed.block {
        return Err(bad_position());
    }
    let tip = path.tip_observation();
    let expires = tip
        .observed_at_utc
        .checked_add(integer(age)?)
        .ok_or_else(bad_position)?;
    let mut result = confirmed.unspent_description(point, tip, now, &expires.to_string())?;
    if let Some((spent, _)) = state.spend {
        if path.block_hash_at(spent.height) != Some(spent.block) {
            return Err(bad_position());
        }
        result["chain_status"] = json!("spent");
        result["spend"] = json!({"txid":spent.transaction.compute_txid(),"block_hash":spent.block,
            "height":spent.height.to_string(),"confirmations":spent.confirmations.to_string()});
    }
    Ok(result.to_string())
}

impl IndexedTransaction {
    fn decoded(&self) -> Result<Transaction, JsValue> {
        let tx = transaction(&self.tx_hex)?;
        bounded_output_total(&tx)?;
        if tx.compute_txid() != self.txid || tx.compute_wtxid() != self.wtxid {
            return Err(bad_position());
        }
        Ok(tx)
    }

    fn confirmed(self, path: &RegtestHeaderPath) -> Result<IndexedConfirmed, JsValue> {
        let IndexedLocation::Confirmed {
            block_hash,
            height,
            confirmations,
        } = &self.location
        else {
            return Err(bad_position());
        };
        let height = integer(height)?;
        let confirmations = integer(confirmations)?;
        let tip = path.tip_observation();
        if height == 0
            || height > tip.height
            || confirmations != tip.height - height + 1
            || path
                .block_hash_at(height)
                .is_some_and(|block| block != *block_hash)
        {
            return Err(bad_position());
        }
        let transaction = self.decoded()?;
        Ok(IndexedConfirmed {
            transaction,
            block: *block_hash,
            height,
            confirmations,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct IndexedCoinbase {
    format: String,
    tip: RegtestElectrumTip,
    transaction: IndexedTransaction,
}

impl IndexedCoinbase {
    pub(super) fn confirm(
        self,
        path: &RegtestHeaderPath,
        height: u64,
        vout: u32,
    ) -> Result<IndexedConfirmed, JsValue> {
        if self.format != "regtest-electrum-coinbase-v1" {
            return Err(bad_position());
        }
        self.tip.check(path)?;
        inspect_electrum_coinbase(
            &self.transaction.tx_hex,
            &height.to_string(),
            &vout.to_string(),
        )?;
        let confirmed = self.transaction.confirmed(path)?;
        if confirmed.height != height {
            return Err(bad_position());
        }
        Ok(confirmed)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct IndexedOutpoint {
    format: String,
    tip: RegtestElectrumTip,
    txid: Txid,
    vout: String,
    script_pubkey: String,
    pub(super) available: bool,
    funding: Option<IndexedTransaction>,
    spender: Option<IndexedTransaction>,
    spend_parent_mtp: Option<String>,
    spend_block_mtp: Option<String>,
}

impl IndexedOutpoint {
    pub(super) fn confirmed_spend_mtp(
        &self,
        path: &RegtestHeaderPath,
    ) -> Result<Option<u64>, JsValue> {
        let tip = path.tip_observation();
        let location = self.spender.as_ref().map(|row| &row.location);
        let Some(IndexedLocation::Confirmed { height, .. }) = location else {
            return if self.spend_block_mtp.is_none() {
                Ok(None)
            } else {
                Err(bad_position())
            };
        };
        let at_tip = integer(height)? == tip.height;
        let mtp = match self.spend_block_mtp.as_deref() {
            Some(value) => integer(value)?,
            None if at_tip => tip.mtp,
            None => return Ok(None),
        };
        let parent = self.spend_parent_mtp.as_deref().ok_or_else(bad_position)?;
        if mtp < integer(parent)? || mtp > tip.mtp || (at_tip && mtp != tip.mtp) {
            return Err(bad_position());
        }
        Ok(Some(mtp))
    }

    pub(super) fn mempool_spender(
        self,
        path: &RegtestHeaderPath,
        funding: &Transaction,
        expected: &bitcoin::TxOut,
    ) -> Result<Option<(Txid, Wtxid, String)>, JsValue> {
        let point = OutPoint::new(funding.compute_txid(), 0);
        self.check(path, point, &expected.script_pubkey)?;
        let Some(original) = self.funding else {
            return if self.spender.is_none() {
                Ok(None)
            } else {
                Err(bad_position())
            };
        };
        let tx = if matches!(original.location, IndexedLocation::Confirmed { .. }) {
            original.confirmed(path)?.transaction
        } else {
            original.decoded()?
        };
        if tx != *funding || tx.output.first() != Some(expected) {
            return Err(bad_position());
        }
        let Some(spender) = self
            .spender
            .filter(|row| matches!(row.location, IndexedLocation::Mempool))
        else {
            return Ok(None);
        };
        Ok(Some((spender.txid, spender.wtxid, spender.tx_hex)))
    }

    fn check(
        &self,
        path: &RegtestHeaderPath,
        point: OutPoint,
        expected_script: &bitcoin::Script,
    ) -> Result<(), JsValue> {
        self.tip.check(path)?;
        if self.format != "regtest-electrum-outpoint-v1"
            || self.txid != point.txid
            || integer(&self.vout)? != u64::from(point.vout)
            || self.script_pubkey != hex::encode(expected_script.as_bytes())
            || self.available && (self.funding.is_none() || self.spender.is_some())
            || self.spend_parent_mtp.is_some()
                != self.spender.as_ref().is_some_and(|spend| {
                    matches!(spend.location, IndexedLocation::Confirmed { .. })
                })
        {
            return Err(bad_position());
        }
        Ok(())
    }

    pub(super) fn confirm(
        self,
        path: &RegtestHeaderPath,
        point: OutPoint,
        expected_script: &bitcoin::Script,
    ) -> Result<(IndexedConfirmed, Option<IndexedConfirmed>), JsValue> {
        self.check(path, point, expected_script)?;
        if !self.available && self.spender.is_none() {
            return Err(bad_position());
        }
        let funding = Self::confirmed_output(self.funding, path, point, expected_script)?;
        let spend = self.spender.map(|tx| tx.confirmed(path)).transpose()?;
        if spend.as_ref().is_some_and(|row| {
            row.height < funding.height
                || row.height == funding.height && row.block != funding.block
                || !row
                    .transaction
                    .input
                    .iter()
                    .any(|input| input.previous_output == point)
        }) {
            return Err(bad_position());
        }
        Ok((funding, spend))
    }

    fn confirmed_output(
        row: Option<IndexedTransaction>,
        path: &RegtestHeaderPath,
        point: OutPoint,
        expected_script: &bitcoin::Script,
    ) -> Result<IndexedConfirmed, JsValue> {
        let output = row.ok_or_else(bad_position)?.confirmed(path)?;
        if output.transaction.compute_txid() != point.txid
            || output
                .transaction
                .output
                .get(point.vout as usize)
                .is_none_or(|out| out.script_pubkey.as_script() != expected_script)
        {
            return Err(bad_position());
        }
        Ok(output)
    }

    pub(super) fn confirmed_spent_by_pending(
        self,
        path: &RegtestHeaderPath,
        point: OutPoint,
        expected_script: &bitcoin::Script,
        pending: &Transaction,
    ) -> Result<IndexedConfirmed, JsValue> {
        self.check(path, point, expected_script)?;
        let spender = self.spender.ok_or_else(bad_position)?;
        if self.available
            || !matches!(spender.location, IndexedLocation::Mempool)
            || spender.decoded()? != *pending
            || !pending
                .input
                .iter()
                .any(|input| input.previous_output == point)
        {
            return Err(bad_position());
        }
        Self::confirmed_output(self.funding, path, point, expected_script)
    }

    pub(super) fn available_pending_output(
        self,
        path: &RegtestHeaderPath,
        point: OutPoint,
        expected: &Transaction,
    ) -> Result<(), JsValue> {
        let output = expected
            .output
            .get(point.vout as usize)
            .ok_or_else(bad_position)?;
        self.check(path, point, &output.script_pubkey)?;
        let observed = self.funding.ok_or_else(bad_position)?;
        if !self.available
            || !matches!(observed.location, IndexedLocation::Mempool)
            || observed.decoded()? != *expected
        {
            return Err(bad_position());
        }
        Ok(())
    }

    pub(super) fn observe_frozen(
        self,
        path: &RegtestHeaderPath,
        funding: &Transaction,
        prevout: &bitcoin::TxOut,
    ) -> Result<IndexedFundingState, JsValue> {
        let confirmed = self
            .funding
            .as_ref()
            .is_some_and(|row| matches!(row.location, IndexedLocation::Confirmed { .. }));
        self.observe_contract(
            path,
            OutPoint::new(funding.compute_txid(), 0),
            prevout,
            (!confirmed).then_some(funding),
        )
    }

    pub(super) fn observe_contract(
        self,
        path: &RegtestHeaderPath,
        point: OutPoint,
        prevout: &bitcoin::TxOut,
        signed: Option<&Transaction>,
    ) -> Result<IndexedFundingState, JsValue> {
        self.check(path, point, &prevout.script_pubkey)?;
        let Some(own) = &self.funding else {
            if self.spender.is_some() {
                return Err(bad_position());
            }
            return Ok(IndexedFundingState {
                funding: None,
                spend: None,
            });
        };
        let funding = own.decoded()?;
        if funding.compute_txid() != point.txid
            || funding.output.get(point.vout as usize) != Some(prevout)
            || signed.is_some_and(|signed| funding != *signed)
        {
            return Err(bad_position());
        }
        if matches!(own.location, IndexedLocation::Mempool) {
            if let Some(spender) = &self.spender {
                if !matches!(spender.location, IndexedLocation::Mempool)
                    || !spender
                        .decoded()?
                        .input
                        .iter()
                        .any(|input| input.previous_output == point)
                {
                    return Err(bad_position());
                }
            }
            return Ok(IndexedFundingState {
                funding: None,
                spend: None,
            });
        }
        if self
            .spender
            .as_ref()
            .is_some_and(|spender| matches!(spender.location, IndexedLocation::Mempool))
        {
            let spender = self.spender.ok_or_else(bad_position)?.decoded()?;
            if !spender
                .input
                .iter()
                .any(|input| input.previous_output == point)
            {
                return Err(bad_position());
            }
            let funding = self.funding.ok_or_else(bad_position)?.confirmed(path)?;
            return Ok(IndexedFundingState {
                funding: Some(funding),
                spend: None,
            });
        }
        let parent_mtp = self.spend_parent_mtp.as_deref().map(integer).transpose()?;
        if parent_mtp.is_some_and(|mtp| mtp > u64::from(u32::MAX)) {
            return Err(bad_position());
        }
        let (funding, spend) = self.confirm(path, point, &prevout.script_pubkey)?;
        Ok(IndexedFundingState {
            funding: Some(funding),
            spend: spend.zip(parent_mtp),
        })
    }
}

pub(super) struct IndexedFundingState {
    pub funding: Option<IndexedConfirmed>,
    pub spend: Option<(IndexedConfirmed, u64)>,
}

pub(super) fn indexed_script_matches(
    script: &[u8],
    start: u64,
    tip: u64,
    observations: &str,
    check_position: impl Fn(u64, BlockHash, &Transaction, Option<&ElectrumMerkle>) -> bool,
) -> Result<Vec<Match>, JsValue> {
    let invalid = || JsValue::from_str("invalid Electrum script history");
    if start == 0 || start > tip || script.is_empty() || observations.len() > 8_000_000 {
        return Err(invalid());
    }
    let rows: Vec<Observation> = serde_json::from_value(
        purity_wire::parse_archive_strict(observations.as_bytes()).map_err(|_| invalid())?,
    )
    .map_err(|_| invalid())?;
    // Anyone can pay to a public script; the byte bound above limits this list.
    if rows.len() > 16_384 {
        return Err(JsValue::from_str("Electrum script history is too large"));
    }
    let mut seen = BTreeSet::new();
    let mut transactions = Vec::with_capacity(rows.len());
    let mut outputs = BTreeMap::new();
    for row in rows {
        let height = integer(&row.height)?;
        if height < start || height > tip || !seen.insert(row.txid) {
            return Err(invalid());
        }
        let tx = transaction(&row.tx_hex)?;
        bounded_output_total(&tx)?;
        if tx.compute_txid() != row.txid
            || !check_position(height, row.block_hash, &tx, row.merkle.as_ref())
        {
            return Err(invalid());
        }
        let wtxid = tx.compute_wtxid();
        for (vout, output) in tx.output.iter().enumerate() {
            if output.script_pubkey.as_bytes() != script {
                continue;
            }
            if outputs.len() == 16_384 {
                return Err(JsValue::from_str("Electrum script history is too large"));
            }
            let outpoint = OutPoint::new(row.txid, u32::try_from(vout).map_err(|_| invalid())?);
            outputs.insert(
                outpoint,
                Match {
                    outpoint,
                    wtxid,
                    output: output.clone(),
                    block: row.block_hash,
                    height,
                    coinbase: tx.is_coinbase(),
                    spend: None,
                },
            );
        }
        transactions.push((row, height, tx, wtxid));
    }
    for (row, height, tx, wtxid) in transactions {
        for input in tx.input {
            if let Some(output) = outputs.get_mut(&input.previous_output) {
                if height < output.height
                    || row.txid == input.previous_output.txid
                    || output.spend.is_some()
                {
                    return Err(invalid());
                }
                output.spend = Some(Spend {
                    txid: row.txid,
                    wtxid,
                    block: row.block_hash,
                    height,
                });
            }
        }
    }
    let mut matches: Vec<_> = outputs.into_values().collect();
    matches.sort_by_key(|output| output.height);
    Ok(matches)
}

#[wasm_bindgen]
pub fn inspect_electrum_script_history(
    script: &str,
    start_height: &str,
    tip_height: &str,
    observations: &str,
) -> Result<String, JsValue> {
    let script = crate::chain::bytes(script, 10_000)?;
    let start = integer(start_height)?;
    let tip = integer(tip_height)?;
    let matches = indexed_script_matches(&script, start, tip, observations, |_, _, _, _| true)?;
    Ok(serde_json::Value::Array(render_script_matches(&matches, tip, true)).to_string())
}

#[wasm_bindgen]
pub fn inspect_electrum_coinbase(raw: &str, height: &str, vout: &str) -> Result<String, JsValue> {
    let invalid = || JsValue::from_str("invalid indexed coinbase");
    let tx = transaction(raw)?;
    bounded_output_total(&tx)?;
    let height: i64 = integer(height)?.try_into().map_err(|_| invalid())?;
    let expected = bitcoin::script::Builder::new()
        .push_int(height)
        .into_script();
    if height == 0
        || !tx.is_coinbase()
        || !tx.input[0]
            .script_sig
            .as_bytes()
            .starts_with(expected.as_bytes())
    {
        return Err(invalid());
    }
    let index: usize = integer(vout)?.try_into().map_err(|_| invalid())?;
    let output = tx.output.get(index).ok_or_else(invalid)?;
    Ok(serde_json::json!({
        "txid":tx.compute_txid(),
        "wtxid":tx.compute_wtxid(),
        "amount_sat":output.value.to_sat().to_string(),
        "script_pubkey":hex::encode(output.script_pubkey.as_bytes()),
    })
    .to_string())
}

#[wasm_bindgen]
pub fn inspect_electrum_spend_output(
    raw: &str,
    vout: &str,
    previous_txid: &str,
    previous_vout: &str,
) -> Result<String, JsValue> {
    let invalid = || JsValue::from_str("invalid indexed spend");
    let tx = transaction(raw)?;
    bounded_output_total(&tx)?;
    let previous = OutPoint::new(
        previous_txid.parse().map_err(|_| invalid())?,
        integer(previous_vout)?.try_into().map_err(|_| invalid())?,
    );
    if tx.is_coinbase()
        || !tx
            .input
            .iter()
            .any(|input| input.previous_output == previous)
    {
        return Err(invalid());
    }
    let index: usize = integer(vout)?.try_into().map_err(|_| invalid())?;
    let output = tx.output.get(index).ok_or_else(invalid)?;
    Ok(serde_json::json!({
        "txid":tx.compute_txid(),
        "wtxid":tx.compute_wtxid(),
        "amount_sat":output.value.to_sat().to_string(),
        "script_pubkey":hex::encode(output.script_pubkey.as_bytes()),
    })
    .to_string())
}

#[wasm_bindgen]
pub fn inspect_electrum_coinbase_height(raw: &str) -> Result<Option<u32>, JsValue> {
    use bitcoin::script::{read_scriptint, Instruction};

    let tx = transaction(raw)?;
    if !tx.is_coinbase() {
        return Ok(None);
    }
    let Some(Ok(Instruction::PushBytes(number))) =
        tx.input[0].script_sig.instructions_minimal().next()
    else {
        return Ok(None);
    };
    Ok(read_scriptint(number.as_bytes())
        .ok()
        .and_then(|height| u32::try_from(height).ok()))
}

#[wasm_bindgen]
pub fn inspect_electrum_outpoint(raw: &str, txid: &str, vout: &str) -> Result<String, JsValue> {
    let invalid = || JsValue::from_str("invalid Electrum outpoint transaction");
    let tx = transaction(raw)?;
    bounded_output_total(&tx)?;
    if tx.compute_txid().to_string() != txid {
        return Err(invalid());
    }
    let index: usize = integer(vout)?.try_into().map_err(|_| invalid())?;
    let output = tx.output.get(index).ok_or_else(invalid)?;
    let coinbase = tx.is_coinbase();
    let inputs = tx.input.iter().filter(|_| !coinbase).take(256).map(|input| {
        serde_json::json!({"txid": input.previous_output.txid, "vout": input.previous_output.vout.to_string()})
    }).collect::<Vec<_>>();
    Ok(serde_json::json!({
        "amount_sat": output.value.to_sat().to_string(), "script_pubkey": hex::encode(output.script_pubkey.as_bytes()),
        "coinbase": coinbase, "inputs": inputs,
    }).to_string())
}

#[cfg(test)]
mod script_history_tests {
    use super::*;
    use bitcoin::{
        absolute::LockTime, hashes::Hash, transaction::Version, Amount, ScriptBuf, Transaction,
        TxIn, TxOut,
    };

    #[test]
    fn dust_paid_to_a_script_does_not_hide_its_history() {
        let script = ScriptBuf::new_p2wsh(&bitcoin::WScriptHash::hash(b"htlc"));
        let block = BlockHash::all_zeros();
        let rows: Vec<_> = (0..300u32)
            .map(|tag| {
                let tx = Transaction {
                    version: Version::TWO,
                    lock_time: LockTime::ZERO,
                    input: vec![TxIn {
                        previous_output: OutPoint::new(
                            Txid::from_byte_array(
                                [tag.to_le_bytes(), [1; 4]]
                                    .concat()
                                    .repeat(4)
                                    .try_into()
                                    .unwrap(),
                            ),
                            0,
                        ),
                        ..TxIn::default()
                    }],
                    output: vec![TxOut {
                        value: Amount::from_sat(330),
                        script_pubkey: script.clone(),
                    }],
                };
                json!({"txid":tx.compute_txid(),"height":"10","block_hash":block,
                    "tx_hex":hex::encode(bitcoin::consensus::serialize(&tx))})
            })
            .collect();
        let matches = indexed_script_matches(
            script.as_bytes(),
            1,
            10,
            &serde_json::Value::Array(rows).to_string(),
            |_, _, _, _| true,
        )
        .unwrap();
        assert_eq!(matches.len(), 300);
    }
}
