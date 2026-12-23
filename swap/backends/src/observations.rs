use crate::Error;
use serde_json::Value;
use std::str::FromStr;

pub(crate) fn coin_number_to_sats(input: &str) -> Result<u64, Error> {
    let (mantissa, exponent) = if let Some((mantissa, exponent)) = input.split_once(['e', 'E']) {
        (
            mantissa,
            exponent.parse::<i32>().map_err(|_| Error::Response)?,
        )
    } else {
        (input, 0)
    };
    if !(-100..=100).contains(&exponent) || mantissa.starts_with('-') {
        return Err(Error::Response);
    }
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !fraction.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Error::Response);
    }
    let digits = format!("{whole}{fraction}");
    let integer = digits.parse::<u128>().map_err(|_| Error::Response)?;
    let scale = exponent - i32::try_from(fraction.len()).map_err(|_| Error::Response)? + 8;
    let sats = if scale >= 0 {
        integer.checked_mul(10_u128.checked_pow(scale as u32).ok_or(Error::Response)?)
    } else {
        let divisor = 10_u128
            .checked_pow((-scale) as u32)
            .ok_or(Error::Response)?;
        if integer % divisor != 0 {
            return Err(Error::Response);
        }
        Some(integer / divisor)
    }
    .ok_or(Error::Response)?;
    u64::try_from(sats).map_err(|_| Error::Response)
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LookupFailure {
    NotFound,
    NotIndexed,
    Pruned,
    Stale,
    WrongChain,
    Unavailable,
    HistoryTooLarge,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObservationSource {
    LocalCoreRpc,
    BrowserHeaderProof,
    Electrum,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TipObservation {
    pub profile: String,
    pub tip_hash: String,
    pub height: u64,
    pub mtp: u64,
    pub block_time: u64,
    pub chainwork: String,
    pub observed_at_utc: u64,
    pub source: ObservationSource,
}
impl TipObservation {
    pub fn same_chain_state(&self, other: &Self) -> bool {
        self.source == other.source
            && self.profile == other.profile
            && self.tip_hash == other.tip_hash
            && self.height == other.height
            && self.mtp == other.mtp
            && self.block_time == other.block_time
            && self.chainwork == other.chainwork
    }

    pub fn is_fresh(&self, now_utc: u64, max_age_seconds: u64) -> bool {
        now_utc >= self.observed_at_utc && now_utc - self.observed_at_utc <= max_age_seconds
    }
    pub fn from_core(
        profile: &str,
        info: &Value,
        header: &Value,
        observed_at_utc: u64,
    ) -> Result<Self, Error> {
        let hash = info["bestblockhash"].as_str().ok_or(Error::Response)?;
        let work = info["chainwork"].as_str().ok_or(Error::Response)?;
        let hex32 = |v: &str| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit());
        let height = info["blocks"].as_u64().ok_or(Error::Response)?;
        let mtp = info["mediantime"].as_u64().ok_or(Error::Response)?;
        let block_time = header["time"].as_u64().ok_or(Error::Response)?;
        if profile.is_empty()
            || info["chain"] != "regtest"
            || !hex32(hash)
            || !hex32(work)
            || work.bytes().all(|b| b == b'0')
            || header["hash"] != hash
            || header["height"] != height
            || header["mediantime"] != mtp
            || header["chainwork"] != work
            || block_time < mtp
            || block_time > observed_at_utc.saturating_add(7200)
        {
            return Err(Error::Response);
        }
        Ok(Self {
            profile: profile.into(),
            tip_hash: hash.into(),
            height,
            mtp,
            block_time,
            chainwork: work.into(),
            observed_at_utc,
            source: ObservationSource::LocalCoreRpc,
        })
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransactionLocation {
    Mempool,
    Confirmed {
        block: bitcoin::BlockHash,
        confirmations: u64,
    },
    Orphaned {
        block: bitcoin::BlockHash,
    },
}
#[derive(Debug, Clone)]
pub struct TransactionObservation {
    pub transaction: bitcoin::Transaction,
    pub location: TransactionLocation,
    pub tip: TipObservation,
}
impl TransactionObservation {
    pub fn from_core(
        requested: bitcoin::Txid,
        block_hint: Option<bitcoin::BlockHash>,
        response: &Value,
        tip: TipObservation,
    ) -> std::result::Result<Self, LookupFailure> {
        let bad = LookupFailure::Unavailable;
        if response["txid"] != requested.to_string() {
            return Err(bad);
        }
        let raw = response["hex"].as_str().ok_or(bad)?;
        let bytes = hex::decode(raw).map_err(|_| bad)?;
        let transaction: bitcoin::Transaction =
            bitcoin::consensus::deserialize(&bytes).map_err(|_| bad)?;
        if transaction.compute_txid() != requested {
            return Err(bad);
        }
        let location = if let Some(hash) = response["blockhash"].as_str() {
            let block = bitcoin::BlockHash::from_str(hash).map_err(|_| bad)?;
            if block_hint.is_some_and(|hint| hint != block) {
                return Err(bad);
            }
            if block_hint.is_some() {
                if response["in_active_chain"] == false
                    && response["confirmations"]
                        .as_i64()
                        .is_some_and(|count| count <= 0)
                {
                    TransactionLocation::Orphaned { block }
                } else if response["in_active_chain"] == true {
                    TransactionLocation::Confirmed {
                        block,
                        confirmations: response["confirmations"]
                            .as_u64()
                            .filter(|n| *n > 0)
                            .ok_or(bad)?,
                    }
                } else {
                    return Err(bad);
                }
            } else {
                match response["confirmations"].as_u64() {
                    Some(0) if response["in_active_chain"] != true => {
                        TransactionLocation::Orphaned { block }
                    }
                    Some(confirmations)
                        if confirmations > 0 && response["in_active_chain"] != false =>
                    {
                        TransactionLocation::Confirmed {
                            block,
                            confirmations,
                        }
                    }
                    None => return Err(bad),
                    _ => return Err(bad),
                }
            }
        } else if block_hint.is_none() && response.get("confirmations").is_none() {
            TransactionLocation::Mempool
        } else {
            return Err(bad);
        };
        Ok(Self {
            transaction,
            location,
            tip,
        })
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UtxoAvailability {
    Unspent,
    Unknown,
}
#[derive(Debug, Clone)]
pub struct UtxoObservation {
    pub outpoint: bitcoin::OutPoint,
    pub amount_sat: u64,
    pub script_pubkey: bitcoin::ScriptBuf,
    pub availability: UtxoAvailability,
    pub tip: TipObservation,
}
impl UtxoObservation {
    pub fn from_known_output(
        outpoint: bitcoin::OutPoint,
        expected: &bitcoin::TxOut,
        response: &Value,
        tip: TipObservation,
    ) -> std::result::Result<Self, LookupFailure> {
        if response.is_null()
            || response["bestblock"] != tip.tip_hash
            || response["confirmations"]
                .as_u64()
                .is_none_or(|depth| depth == 0)
            || response["scriptPubKey"]["hex"] != hex::encode(expected.script_pubkey.as_bytes())
            || response["value"]
                .as_number()
                .and_then(|value| coin_number_to_sats(&value.to_string()).ok())
                != Some(expected.value.to_sat())
        {
            return Err(LookupFailure::Unavailable);
        }
        Ok(Self {
            outpoint,
            amount_sat: expected.value.to_sat(),
            script_pubkey: expected.script_pubkey.clone(),
            availability: UtxoAvailability::Unspent,
            tip,
        })
    }

    pub fn from_core(
        funding: &TransactionObservation,
        vout: u32,
        response: &Value,
        tip: TipObservation,
    ) -> std::result::Result<Self, LookupFailure> {
        if funding.tip.profile != tip.profile
            || funding.tip.tip_hash != tip.tip_hash
            || funding.tip.height != tip.height
            || funding.tip.chainwork != tip.chainwork
            || matches!(funding.location, TransactionLocation::Orphaned { .. })
        {
            return Err(LookupFailure::Stale);
        }
        let output = funding
            .transaction
            .output
            .get(vout as usize)
            .ok_or(LookupFailure::Unavailable)?;
        let availability = if response.is_null() {
            UtxoAvailability::Unknown
        } else {
            if response["bestblock"] != tip.tip_hash {
                return Err(LookupFailure::Stale);
            }
            let expected_confirmations = match funding.location {
                TransactionLocation::Mempool => 0,
                TransactionLocation::Confirmed { confirmations, .. } => confirmations,
                TransactionLocation::Orphaned { .. } => return Err(LookupFailure::Stale),
            };
            if response["confirmations"].as_u64() != Some(expected_confirmations)
                || response["scriptPubKey"]["hex"] != hex::encode(output.script_pubkey.as_bytes())
                || response["value"]
                    .as_number()
                    .and_then(|value| coin_number_to_sats(&value.to_string()).ok())
                    != Some(output.value.to_sat())
            {
                return Err(LookupFailure::Unavailable);
            }
            UtxoAvailability::Unspent
        };
        Ok(Self {
            outpoint: bitcoin::OutPoint::new(funding.transaction.compute_txid(), vout),
            amount_sat: output.value.to_sat(),
            script_pubkey: output.script_pubkey.clone(),
            availability,
            tip,
        })
    }
}
#[derive(Debug, Clone)]
pub struct SpendingObservation {
    pub outpoint: bitcoin::OutPoint,
    pub transaction: TransactionObservation,
}
impl SpendingObservation {
    pub fn from_transaction(
        outpoint: bitcoin::OutPoint,
        transaction: TransactionObservation,
    ) -> std::result::Result<Self, LookupFailure> {
        if matches!(transaction.location, TransactionLocation::Orphaned { .. })
            || !transaction
                .transaction
                .input
                .iter()
                .any(|input| input.previous_output == outpoint)
        {
            return Err(LookupFailure::Unavailable);
        }
        Ok(Self {
            outpoint,
            transaction,
        })
    }
}
