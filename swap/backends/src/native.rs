use crate::observations::coin_number_to_sats;
use crate::*;
use serde_json::Value;
use std::collections::HashSet;
use std::str::FromStr;

pub(crate) mod submission;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RbfPolicy {
    Always,
    Unknown,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeeEstimate {
    pub requested_blocks: u32,
    pub blocks: u32,
    pub sat_per_kvb: u64,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeePolicy {
    pub mempool_sat_per_kvb: u64,
    pub relay_sat_per_kvb: u64,
    pub estimate: Option<FeeEstimate>,
}
impl FeePolicy {
    pub fn from_core(target: u32, pool: &Value, estimate: &Value) -> Result<Self, Error> {
        let rate = |name: &str| -> Result<u64, Error> {
            let raw = pool[name].as_number().ok_or(Error::Response)?;
            let sats = coin_number_to_sats(&raw.to_string())?;
            if sats > 2_100_000_000_000_000 {
                return Err(Error::Response);
            }
            Ok(sats)
        };
        Ok(Self {
            mempool_sat_per_kvb: rate("mempoolminfee")?,
            relay_sat_per_kvb: rate("minrelaytxfee")?,
            estimate: FeeEstimate::from_core(target, estimate)?,
        })
    }
}
impl FeeEstimate {
    pub fn from_core(requested_blocks: u32, value: &Value) -> Result<Option<Self>, Error> {
        if !(1..=1008).contains(&requested_blocks) {
            return Err(Error::Response);
        }
        let blocks = value["blocks"].as_u64().ok_or(Error::Response)?;
        if blocks > 1008 {
            return Err(Error::Response);
        }
        if let Some(errors) = value.get("errors") {
            let errors = errors.as_array().ok_or(Error::Response)?;
            if errors.is_empty()
                || !errors
                    .iter()
                    .all(|v| v.as_str().is_some_and(|s| !s.is_empty()))
                || value.get("feerate").is_some()
            {
                return Err(Error::Response);
            }
            return Ok(None);
        }
        if blocks == 0 {
            return Err(Error::Response);
        }
        let rate = value["feerate"].as_number().ok_or(Error::Response)?;
        let sat_per_kvb = coin_number_to_sats(&rate.to_string())?;
        if sat_per_kvb == 0 || sat_per_kvb > 2_100_000_000_000_000 {
            return Err(Error::Response);
        }
        Ok(Some(Self {
            requested_blocks,
            blocks: u32::try_from(blocks).map_err(|_| Error::Response)?,
            sat_per_kvb,
        }))
    }
}
#[derive(Debug, Clone)]
pub struct FeeObservation {
    pub estimate: Option<FeeEstimate>,
    pub tip: TipObservation,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MempoolPackageFee {
    pub base_fee_sat: u64,
    pub descendant_fee_sat: u64,
    pub descendant_count: u64,
}
impl MempoolPackageFee {
    pub fn from_core_with_descendants(
        txid: bitcoin::Txid,
        parent: &Value,
        descendants: &Value,
    ) -> Result<Self, Error> {
        let rows = descendants.as_object().ok_or(Error::Response)?;
        let count = parent["descendantcount"].as_u64().ok_or(Error::Response)?;
        if !(1..=256).contains(&count) || count != rows.len() as u64 + 1 {
            return Err(Error::Response);
        }
        let base = coin_number_to_sats(
            &parent["fees"]["base"]
                .as_number()
                .ok_or(Error::Response)?
                .to_string(),
        )?;
        if base == 0 || base > 2_100_000_000_000_000 {
            return Err(Error::Response);
        }
        let mut total = base;
        for (id, entry) in rows {
            let parsed = bitcoin::Txid::from_str(id).map_err(|_| Error::Response)?;
            if parsed == txid || parsed.to_string() != *id {
                return Err(Error::Response);
            }
            let fee = coin_number_to_sats(
                &entry["fees"]["base"]
                    .as_number()
                    .ok_or(Error::Response)?
                    .to_string(),
            )?;
            total = total
                .checked_add(fee)
                .filter(|n| *n <= 2_100_000_000_000_000)
                .ok_or(Error::Response)?;
        }
        Ok(Self {
            base_fee_sat: base,
            descendant_fee_sat: total,
            descendant_count: count,
        })
    }
}
#[derive(Debug, Clone)]
pub struct MempoolPackageObservation {
    pub fee: MempoolPackageFee,
    /// Node-local modified aggregate, not the prioritisation delta or miner fee.
    pub modified_descendant_fee_sat: i64,
    pub tip: TipObservation,
}
impl MempoolPackageObservation {
    pub fn replacement_fee_floor_sat(&self) -> Result<u64, Error> {
        if self.fee.base_fee_sat == 0
            || self.fee.descendant_fee_sat < self.fee.base_fee_sat
            || self.fee.descendant_fee_sat > 2_100_000_000_000_000
            || !(1..=256).contains(&self.fee.descendant_count)
            || self.modified_descendant_fee_sat.unsigned_abs() > 2_100_000_000_000_000
        {
            return Err(Error::Response);
        }
        Ok(self
            .fee
            .descendant_fee_sat
            .max(u64::try_from(self.modified_descendant_fee_sat).unwrap_or(0)))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MempoolAncestorPackageFee {
    pub base_fee_sat: u64,
    pub base_vsize: u64,
    pub ancestor_fee_sat: u64,
    pub ancestor_vsize: u64,
    pub ancestor_count: u64,
}
impl MempoolAncestorPackageFee {
    pub fn from_core(parent: &Value, ancestors: &Value) -> Result<Self, Error> {
        let count = parent["ancestorcount"].as_u64().ok_or(Error::Response)?;
        let size = parent["vsize"]
            .as_u64()
            .filter(|value| *value > 0)
            .ok_or(Error::Response)?;
        let base = coin_number_to_sats(
            &parent["fees"]["base"]
                .as_number()
                .ok_or(Error::Response)?
                .to_string(),
        )?;
        let ancestors = ancestors.as_object().ok_or(Error::Response)?;
        let mut total_size = size;
        let mut total_fee = base;
        for (txid, entry) in ancestors {
            let parsed: bitcoin::Txid = txid.parse().map_err(|_| Error::Response)?;
            if parsed.to_string() != *txid {
                return Err(Error::Response);
            }
            let vsize = entry["vsize"]
                .as_u64()
                .filter(|value| *value > 0)
                .ok_or(Error::Response)?;
            let fee = coin_number_to_sats(
                &entry["fees"]["base"]
                    .as_number()
                    .ok_or(Error::Response)?
                    .to_string(),
            )?;
            total_size = total_size.checked_add(vsize).ok_or(Error::Response)?;
            total_fee = total_fee.checked_add(fee).ok_or(Error::Response)?;
        }
        if base == 0
            || total_fee > 2_100_000_000_000_000
            || count
                != u64::try_from(ancestors.len())
                    .map_err(|_| Error::Response)?
                    .checked_add(1)
                    .ok_or(Error::Response)?
            || parent["ancestorsize"].as_u64() != Some(total_size)
        {
            return Err(Error::Response);
        }
        Ok(Self {
            base_fee_sat: base,
            base_vsize: size,
            ancestor_fee_sat: total_fee,
            ancestor_vsize: total_size,
            ancestor_count: count,
        })
    }
}
#[derive(Debug, Clone)]
pub struct MempoolAncestorPackageObservation {
    pub fee: MempoolAncestorPackageFee,
    pub tip: TipObservation,
}
pub fn rbf_policy(info: &Value) -> RbfPolicy {
    if info["fullrbf"] == true {
        RbfPolicy::Always
    } else {
        RbfPolicy::Unknown
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryMode {
    TxIndex,
    BlockHint,
    Unknown,
}
pub fn classify_transaction_error(
    code: i64,
    message: &str,
    block_hint: bool,
    history: HistoryMode,
    pruned: bool,
) -> LookupFailure {
    if block_hint {
        if code == -5 && message.starts_with("Block hash not found") {
            return LookupFailure::Stale;
        }
        if code == -1 && message.starts_with("Block not available") && pruned {
            return LookupFailure::Pruned;
        }
        if code == -5 && message.starts_with("No such transaction found in the provided block") {
            return LookupFailure::NotFound;
        }
    } else if code == -5 {
        if message.starts_with("No such mempool transaction. Use -txindex")
            || message.starts_with("No such mempool transaction. Blockchain transactions are still in the process of being indexed")
        {
            return LookupFailure::NotIndexed;
        }
        if message.starts_with("No such mempool or blockchain transaction")
            && history == HistoryMode::TxIndex
        {
            return LookupFailure::NotFound;
        }
    }
    LookupFailure::Unavailable
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoreCapabilities {
    pub history: HistoryMode,
    pub rbf: RbfPolicy,
    pub mempool_query: bool,
    pub confirmed_script_scan: bool,
    pub pruned: bool,
    pub tip_hash: bitcoin::BlockHash,
    pub tip_height: u64,
    pub tip_chainwork: bitcoin::pow::Work,
    pub observed_at_utc: u64,
}
impl CoreCapabilities {
    pub fn from_core(
        info: &Value,
        mempool: &Value,
        indexes: Option<&Value>,
        mempool_snapshot: Option<&Value>,
        observed_at_utc: u64,
    ) -> Result<Self, Error> {
        if info["chain"] != "regtest" {
            return Err(Error::Chain);
        }
        let height = info["blocks"].as_u64().ok_or(Error::Response)?;
        let tip_hash =
            bitcoin::BlockHash::from_str(info["bestblockhash"].as_str().ok_or(Error::Response)?)
                .map_err(|_| Error::Response)?;
        let work_bytes: [u8; 32] = hex::decode(info["chainwork"].as_str().ok_or(Error::Response)?)
            .map_err(|_| Error::Response)?
            .try_into()
            .map_err(|_| Error::Response)?;
        let pruned = info["pruned"].as_bool().ok_or(Error::Response)?;
        if !mempool["fullrbf"].is_boolean() {
            return Err(Error::Response);
        }
        let mempool_query = if let Some(snapshot) = mempool_snapshot {
            snapshot["txids"].as_array().ok_or(Error::Response)?;
            snapshot["mempool_sequence"]
                .as_u64()
                .ok_or(Error::Response)?;
            true
        } else {
            false
        };
        let indexed = if let Some(index) = indexes.and_then(|v| v.get("txindex")) {
            let synced = index["synced"].as_bool().ok_or(Error::Response)?;
            let indexed_height = index["best_block_height"].as_u64().ok_or(Error::Response)?;
            synced && indexed_height >= height
        } else {
            false
        };
        let history = if indexed {
            HistoryMode::TxIndex
        } else if !pruned {
            HistoryMode::BlockHint
        } else {
            HistoryMode::Unknown
        };
        Ok(Self {
            history,
            rbf: rbf_policy(mempool),
            mempool_query,
            confirmed_script_scan: !pruned,
            pruned,
            tip_hash,
            tip_height: height,
            tip_chainwork: bitcoin::pow::Work::from_be_bytes(work_bytes),
            observed_at_utc,
        })
    }
}
pub fn check_chain(info: &Value, observed: &str, expected: &str) -> Result<(), Error> {
    if info["chain"] != "regtest" || expected.is_empty() || observed != expected {
        return Err(Error::Chain);
    }
    Ok(())
}
#[derive(Debug, Clone)]
pub enum SpendingLookup {
    Unknown,
    Observed(Box<SpendingObservation>),
}
#[derive(Debug, Clone)]
pub struct ScriptOutputMatch {
    pub outpoint: bitcoin::OutPoint,
    pub value_sat: u64,
    pub inclusion: VerifiedInclusion,
}
#[derive(Debug, Clone)]
pub struct ConfirmedScriptScan {
    pub path: RegtestHeaderPath,
    pub next_height: u64,
    pub matches: Vec<ScriptOutputMatch>,
}
#[derive(Debug, Clone)]
pub struct ConfirmedSpendMatch {
    pub spending: SpendingObservation,
    pub inclusion: VerifiedInclusion,
}
#[derive(Debug, Clone)]
pub struct ConfirmedSpendScan {
    pub path: RegtestHeaderPath,
    pub next_height: u64,
    pub matches: Vec<ConfirmedSpendMatch>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MempoolSnapshot {
    pub txids: Vec<bitcoin::Txid>,
    pub sequence: u64,
}
impl MempoolSnapshot {
    pub fn from_core(value: &Value) -> Result<Self, Error> {
        let rows = value["txids"].as_array().ok_or(Error::Response)?;
        if rows.len() > 10_000 {
            return Err(Error::Response);
        }
        let sequence = value["mempool_sequence"]
            .as_u64()
            .filter(|number| *number > 0)
            .ok_or(Error::Response)?;
        let mut txids = Vec::with_capacity(rows.len());
        let mut seen = HashSet::with_capacity(rows.len());
        for row in rows {
            let txid = bitcoin::Txid::from_str(row.as_str().ok_or(Error::Response)?)
                .map_err(|_| Error::Response)?;
            if !seen.insert(txid) {
                return Err(Error::Response);
            }
            txids.push(txid);
        }
        txids.sort_unstable();
        Ok(Self { txids, sequence })
    }
}
#[derive(Debug, Clone)]
pub struct MempoolScriptOutputMatch {
    pub outpoint: bitcoin::OutPoint,
    pub value_sat: u64,
    pub transaction: bitcoin::Transaction,
}
#[derive(Debug, Clone)]
pub struct MempoolScriptScan {
    pub tip: TipObservation,
    pub sequence: u64,
    pub matches: Vec<MempoolScriptOutputMatch>,
}
#[derive(Debug, Clone)]
pub enum TransactionPollState {
    NotFound,
    Mempool(TransactionObservation),
    Confirmed {
        observation: TransactionObservation,
        inclusion: VerifiedInclusion,
    },
    Orphaned(TransactionObservation),
}
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum BroadcastOutcome {
    Accepted { txid: bitcoin::Txid },
    Unknown { txid: bitcoin::Txid },
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MempoolAcceptance {
    Allowed,
    Rejected,
}
impl MempoolAcceptance {
    pub fn from_core(
        transaction: &bitcoin::Transaction,
        expected_fee_sat: u64,
        response: &Value,
    ) -> Result<Self, Error> {
        let rows = response.as_array().ok_or(Error::Response)?;
        if rows.len() != 1
            || rows[0]["txid"] != transaction.compute_txid().to_string()
            || rows[0]["wtxid"] != transaction.compute_wtxid().to_string()
        {
            return Err(Error::Response);
        }
        match rows[0]["allowed"].as_bool() {
            Some(true) => {
                let fee = rows[0]["fees"]["base"]
                    .as_number()
                    .ok_or(Error::Response)
                    .and_then(|value| coin_number_to_sats(&value.to_string()))?;
                if rows[0]["vsize"].as_u64() != Some(transaction.vsize() as u64)
                    || fee != expected_fee_sat
                {
                    return Err(Error::Response);
                }
                Ok(Self::Allowed)
            }
            Some(false) => Ok(Self::Rejected),
            None => Err(Error::Response),
        }
    }
}
#[derive(Debug, Clone)]
pub struct TransactionPoll {
    pub path: RegtestHeaderPath,
    pub state: TransactionPollState,
}

pub trait RegtestScriptSource {
    fn observe_regtest_header_path(
        &self,
        profile: &str,
    ) -> Result<RegtestHeaderPath, LookupFailure>;

    fn observe_regtest_headers_at(
        &self,
        profile: &str,
        _heights: &[u64],
    ) -> Result<RegtestHeaderPath, LookupFailure> {
        self.observe_regtest_header_path(profile)
    }

    fn scan_confirmed_script(
        &self,
        script: &bitcoin::Script,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ConfirmedScriptScan, LookupFailure>;

    fn scan_confirmed_spends(
        &self,
        outpoint: bitcoin::OutPoint,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ConfirmedSpendScan, LookupFailure>;
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum AccessRequest {
    Tip {},
    ElectrumPositions {
        heights: Vec<String>,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumCoinbase {
        height: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumTransaction {
        txid: bitcoin::Txid,
        height: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumScriptHistory {
        script_pubkey: String,
        from_height: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumScriptMempool {
        script_pubkey: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumScriptTransaction {
        script_pubkey: String,
        txid: bitcoin::Txid,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumOutpoint {
        script_pubkey: String,
        txid: bitcoin::Txid,
        vout: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumFee {
        blocks: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumFundingBroadcast {
        raw: String,
        txid: bitcoin::Txid,
        wtxid: bitcoin::Wtxid,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumCancelBroadcast {
        raw: String,
        txid: bitcoin::Txid,
        wtxid: bitcoin::Wtxid,
        fee_sat: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumCpfpBroadcast {
        raw: String,
        txid: bitcoin::Txid,
        wtxid: bitcoin::Wtxid,
        parent_wtxid: bitcoin::Wtxid,
        fee_sat: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumRefundBroadcast {
        raw: String,
        txid: bitcoin::Txid,
        wtxid: bitcoin::Wtxid,
        fee_sat: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
    ElectrumRedeemBroadcast {
        raw: String,
        txid: bitcoin::Txid,
        wtxid: bitcoin::Wtxid,
        fee_sat: String,
        expected_tip_hash: bitcoin::BlockHash,
    },
}
