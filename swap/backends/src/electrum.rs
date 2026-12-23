use crate::native::submission::{canonical_transaction, checked_htlc_tx, checked_submission_fee};
use crate::{
    BroadcastOutcome, ConfirmedScriptScan, ConfirmedSpendMatch, ConfirmedSpendScan,
    CoreCapabilities, Error, FeeEstimate, FeeObservation, HistoryMode, LookupFailure,
    ObservationSource, RbfPolicy, RegtestHeaderPath, RegtestRuntimeProfile, RegtestScriptSource,
    ScriptOutputMatch, SpendingObservation, TipObservation, TransactionLocation,
    TransactionObservation, TransactionPoll, TransactionPollState, VerifiedInclusion,
    VerifiedRegtestHtlcOutput,
};
use bitcoin::{
    block::Header,
    consensus::{deserialize, serialize},
    hashes::{sha256, Hash},
    secp256k1::{Message, Secp256k1},
    sighash::SighashCache,
    Amount, CompressedPublicKey, EcdsaSighashType, OutPoint, Script, ScriptBuf, Transaction, TxIn,
    TxOut, Txid, Wtxid,
};
use rustls::{pki_types::ServerName, ClientConfig, ClientConnection, RootCertStore, StreamOwned};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    io::{BufRead, BufReader, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    str::FromStr,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::Url;

const MAX_TIP_HEIGHT: u64 = 999_999;
const TIMEOUT: Duration = Duration::from_secs(5);
// Read timeouts apply per read; this bounds a server that drips bytes.
const SESSION_DEADLINE: Duration = Duration::from_secs(120);
// Anyone can pay to a public script, so a script list is bounded by bytes
// and rows, not by the number of outputs a contract expects.
const MAX_SCRIPT_ROWS: usize = 50_000;

fn unspent_entry(rows: &[(OutPoint, i64, u64)], point: OutPoint) -> Option<(i64, u64)> {
    rows.iter()
        .find(|(at, _, _)| *at == point)
        .map(|&(_, height, value)| (height, value))
}

fn unavailable(error: Error) -> LookupFailure {
    match error {
        Error::HistoryTooLarge => LookupFailure::HistoryTooLarge,
        _ => LookupFailure::Unavailable,
    }
}

mod funding_inputs;

fn regtest_p2wpkh_witness(
    input: &TxIn,
) -> Result<(bitcoin::ecdsa::Signature, CompressedPublicKey, ScriptBuf), Error> {
    if input.previous_output.is_null() || !input.script_sig.is_empty() || input.witness.len() != 2 {
        return Err(Error::Config);
    }
    let mut witness = input.witness.iter();
    let sig = bitcoin::ecdsa::Signature::from_slice(witness.next().ok_or(Error::Config)?)
        .map_err(|_| Error::Config)?;
    let key = CompressedPublicKey::from_slice(witness.next().ok_or(Error::Config)?)
        .map_err(|_| Error::Config)?;
    if sig.sighash_type != EcdsaSighashType::All {
        return Err(Error::Config);
    }
    Ok((sig, key, ScriptBuf::new_p2wpkh(&key.wpubkey_hash())))
}

pub struct ElectrumBackend {
    host: String,
    port: u16,
    tls: Option<Arc<ClientConfig>>,
    profile: RegtestRuntimeProfile,
}

pub struct ElectrumOutpointObservation {
    pub path: RegtestHeaderPath,
    pub funding: Option<TransactionObservation>,
    pub spender: Option<SpendingObservation>,
    pub available: bool,
}

pub struct ElectrumScriptMempool {
    pub tip: TipObservation,
    pub transactions: Vec<Transaction>,
}

pub struct ElectrumIndexedTransaction {
    pub height: u64,
    pub transaction: Transaction,
}

enum ScriptTarget<'a> {
    Script {
        script: &'a Script,
        expected_tip: Option<bitcoin::BlockHash>,
    },
    Spends(OutPoint),
}

pub struct ElectrumScriptHistory {
    pub path: RegtestHeaderPath,
    pub next_height: u64,
    pub transactions: Vec<ElectrumIndexedTransaction>,
}

fn inclusion(
    path: &RegtestHeaderPath,
    row: &ElectrumIndexedTransaction,
    txid: Txid,
) -> Result<VerifiedInclusion, LookupFailure> {
    let tip = path.tip_observation();
    Ok(VerifiedInclusion {
        block_hash: path
            .block_hash_at(row.height)
            .ok_or(LookupFailure::WrongChain)?,
        height: row.height,
        txid,
        profile: tip.profile.clone(),
        tip_hash: path
            .block_hash_at(tip.height)
            .ok_or(LookupFailure::WrongChain)?,
        tip_height: tip.height,
        tip_chainwork: tip.chainwork.clone(),
        confirmations: tip.height - row.height + 1,
    })
}

impl ElectrumBackend {
    pub fn bound_runtime_profile_id(&self) -> &str {
        self.profile.id()
    }

    pub fn funding_capabilities(
        &self,
        path: &RegtestHeaderPath,
    ) -> Result<CoreCapabilities, Error> {
        let tip = path.tip_observation();
        if tip.source != ObservationSource::Electrum || tip.profile != self.profile.id() {
            return Err(Error::Chain);
        }
        let work = hex::decode(&tip.chainwork).map_err(|_| Error::Chain)?;
        Ok(CoreCapabilities {
            history: HistoryMode::BlockHint,
            rbf: RbfPolicy::Unknown,
            mempool_query: false,
            confirmed_script_scan: true,
            pruned: false,
            tip_height: tip.height,
            observed_at_utc: tip.observed_at_utc,
            tip_hash: path.block_hash_at(tip.height).ok_or(Error::Chain)?,
            tip_chainwork: bitcoin::pow::Work::from_be_bytes(
                work.try_into().map_err(|_| Error::Chain)?,
            ),
        })
    }

    pub fn from_runtime_profile(
        endpoint: &str,
        profile: &RegtestRuntimeProfile,
    ) -> Result<Self, Error> {
        let endpoint = Url::parse(endpoint).map_err(|_| Error::Config)?;
        let hostname = endpoint.host_str().ok_or(Error::Config)?;
        let host = hostname.trim_matches(['[', ']']).to_owned();
        let port = endpoint
            .port()
            .filter(|port| *port != 0)
            .ok_or(Error::Config)?;
        if !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || !matches!(endpoint.path(), "" | "/")
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err(Error::Config);
        }
        let tls = match endpoint.scheme() {
            "ssl" => {
                let roots =
                    RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
                let config = ClientConfig::builder_with_provider(Arc::new(
                    rustls::crypto::ring::default_provider(),
                ))
                .with_safe_default_protocol_versions()
                .map_err(|_| Error::Config)?
                .with_root_certificates(roots)
                .with_no_client_auth();
                Some(Arc::new(config))
            }
            "tcp" if matches!(host.as_str(), "127.0.0.1" | "::1") => None,
            _ => return Err(Error::Config),
        };
        Ok(Self {
            host,
            port,
            tls,
            profile: profile.clone(),
        })
    }

    pub fn tip_position(&self) -> Result<(u64, Header), Error> {
        let mut session = self.connect()?;
        self.observe_anchor(&mut session)?;
        let tip = session.tip()?;
        if tip.0 < self.profile.anchor_height() {
            return Err(Error::Chain);
        }
        Ok(tip)
    }

    pub fn estimate_fee(&self, target_blocks: u32, profile: &str) -> Result<FeeObservation, Error> {
        if !(1..=1008).contains(&target_blocks) || profile != self.bound_runtime_profile_id() {
            return Err(Error::Config);
        }
        let mut session = self.connect()?;
        let path = self.read_path(&mut session, &[])?;
        let result = session.call("blockchain.estimatefee", json!([target_blocks]))?;
        let tip = path.tip_observation();
        let (height, header) = session.tip()?;
        if height != tip.height || header.block_hash().to_string() != tip.tip_hash {
            return Err(Error::Chain);
        }
        let number = result.as_number().ok_or(Error::Response)?;
        let estimate = if number.as_f64() == Some(-1.0) {
            None
        } else {
            let sat_per_kvb = crate::observations::coin_number_to_sats(&number.to_string())?;
            if !(1..=Amount::MAX_MONEY.to_sat()).contains(&sat_per_kvb) {
                return Err(Error::Response);
            }
            Some(FeeEstimate {
                requested_blocks: target_blocks,
                blocks: target_blocks,
                sat_per_kvb,
            })
        };
        Ok(FeeObservation {
            estimate,
            tip: tip.clone(),
        })
    }

    pub fn observe_coinbase_at(
        &self,
        height: u64,
        expected_tip: bitcoin::BlockHash,
    ) -> Result<TransactionObservation, LookupFailure> {
        let mut session = self.connect().map_err(unavailable)?;
        let path = self
            .read_path(&mut session, &[height])
            .map_err(unavailable)?;
        let tip = path.tip_observation();
        if path.block_hash_at(tip.height) != Some(expected_tip) {
            return Err(LookupFailure::Stale);
        }
        let block = path.block_hash_at(height).ok_or(LookupFailure::NotFound)?;
        let transaction = session
            .coinbase(height, &mut 4_000_000)
            .map_err(unavailable)?;
        let (tip_height, current) = session.tip().map_err(unavailable)?;
        if tip_height != tip.height || current.block_hash() != expected_tip {
            return Err(LookupFailure::Stale);
        }
        Ok(TransactionObservation {
            transaction,
            location: TransactionLocation::Confirmed {
                block,
                confirmations: tip.height - height + 1,
            },
            tip: tip.clone(),
        })
    }

    pub fn confirmed_script_history(
        &self,
        script: &Script,
        from_height: u64,
        expected_tip: bitcoin::BlockHash,
    ) -> Result<ElectrumScriptHistory, LookupFailure> {
        self.scan_script_range(
            ScriptTarget::Script {
                script,
                expected_tip: Some(expected_tip),
            },
            from_height,
            128,
            None,
            self.bound_runtime_profile_id(),
        )
    }

    fn observe_anchor(&self, session: &mut ElectrumSession) -> Result<Header, Error> {
        let anchor = session.header(self.profile.anchor_height())?;
        if anchor.block_hash().to_string() != self.profile.anchor_hash() {
            return Err(Error::Chain);
        }
        Ok(anchor)
    }

    pub fn observe_script_outpoint(
        &self,
        point: OutPoint,
        script: &Script,
    ) -> Result<ElectrumOutpointObservation, LookupFailure> {
        self.observe_script_outpoint_at(point, script, None)
    }

    pub fn observe_confirmed_htlc_output(
        &self,
        point: OutPoint,
        expected_wtxid: impl Into<Option<Wtxid>>,
        expected_output: &TxOut,
        min_confirmations: u64,
        max_age_seconds: u64,
    ) -> Result<(RegtestHeaderPath, VerifiedRegtestHtlcOutput), LookupFailure> {
        self.observe_confirmed_htlc_output_inner(
            point,
            expected_wtxid.into(),
            expected_output,
            min_confirmations,
            max_age_seconds,
            None,
        )
    }

    /// Confirms the output and the exact pending transaction currently spending it.
    pub fn observe_confirmed_htlc_output_with_pending_spender(
        &self,
        point: OutPoint,
        expected_wtxid: Option<Wtxid>,
        expected_output: &TxOut,
        min_confirmations: u64,
        max_age_seconds: u64,
        pending: &Transaction,
    ) -> Result<(RegtestHeaderPath, VerifiedRegtestHtlcOutput), LookupFailure> {
        self.observe_confirmed_htlc_output_inner(
            point,
            expected_wtxid,
            expected_output,
            min_confirmations,
            max_age_seconds,
            Some(pending),
        )
    }

    fn observe_confirmed_htlc_output_inner(
        &self,
        point: OutPoint,
        expected_wtxid: Option<Wtxid>,
        expected_output: &TxOut,
        min_confirmations: u64,
        max_age_seconds: u64,
        pending: Option<&Transaction>,
    ) -> Result<(RegtestHeaderPath, VerifiedRegtestHtlcOutput), LookupFailure> {
        if !expected_output.script_pubkey.is_p2wsh()
            || expected_output.value == Amount::ZERO
            || min_confirmations == 0
            || max_age_seconds == 0
        {
            return Err(LookupFailure::WrongChain);
        }
        let observation = self.observe_script_outpoint(point, &expected_output.script_pubkey)?;
        let funding = observation.funding.ok_or(LookupFailure::NotFound)?;
        let TransactionLocation::Confirmed {
            block,
            confirmations,
        } = funding.location
        else {
            return Err(LookupFailure::NotFound);
        };
        if confirmations < min_confirmations {
            return Err(LookupFailure::NotFound);
        }
        let matches_availability = match (pending, observation.spender) {
            (None, None) => observation.available,
            (Some(expected), Some(actual)) => {
                !observation.available
                    && matches!(actual.transaction.location, TransactionLocation::Mempool)
                    && actual.transaction.transaction == *expected
            }
            _ => false,
        };
        if !matches_availability {
            return Err(LookupFailure::Unavailable);
        }
        let funding_wtxid = funding.transaction.compute_wtxid();
        if expected_wtxid.is_some_and(|expected| expected != funding_wtxid)
            || funding.transaction.output.get(point.vout as usize) != Some(expected_output)
        {
            return Err(LookupFailure::WrongChain);
        }
        let path = observation.path;
        let tip = path.tip_observation();
        let height = tip.height - confirmations + 1;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| LookupFailure::Unavailable)?
            .as_secs();
        let inclusion = VerifiedInclusion {
            block_hash: block,
            height,
            txid: point.txid,
            profile: tip.profile.clone(),
            tip_hash: path
                .block_hash_at(tip.height)
                .ok_or(LookupFailure::WrongChain)?,
            tip_height: tip.height,
            tip_chainwork: tip.chainwork.clone(),
            confirmations,
        };
        let verified = VerifiedRegtestHtlcOutput::from_electrum(
            point,
            funding_wtxid,
            expected_output,
            inclusion,
            tip,
            now,
            max_age_seconds,
        )
        .map_err(|_| LookupFailure::Stale)?;
        Ok((path, verified))
    }

    pub fn observe_script_outpoint_at(
        &self,
        point: OutPoint,
        script: &Script,
        expected_tip: Option<bitcoin::BlockHash>,
    ) -> Result<ElectrumOutpointObservation, LookupFailure> {
        let mut session = self.connect().map_err(unavailable)?;
        let mut path = self.read_path(&mut session, &[]).map_err(unavailable)?;
        let tip = path.tip_observation().clone();
        if expected_tip.is_some_and(|hash| path.block_hash_at(tip.height) != Some(hash)) {
            return Err(LookupFailure::Stale);
        }
        let mut listed = session.unspent(script, tip.height).map_err(unavailable)?;
        let unspent = unspent_entry(&listed, point);
        let mut history = session.history(script, tip.height).map_err(unavailable)?;
        // Transactions that only paid to the script still list that output as
        // unspent. Read them only when the spender is not among the others.
        let listed_txids: HashSet<Txid> = listed.iter().map(|(at, _, _)| at.txid).collect();
        let (first, later): (Vec<_>, Vec<_>) = history
            .iter()
            .copied()
            .filter(|(txid, _)| {
                *txid == point.txid || unspent.is_none() || !listed_txids.contains(txid)
            })
            .partition(|(txid, _)| *txid == point.txid || !listed_txids.contains(txid));
        let mut funding = None;
        let mut spender = None;
        let mut remaining = 16_000_000;
        for (index, &(txid, height)) in first.iter().chain(&later).enumerate() {
            if index >= first.len() && spender.is_some() {
                break;
            }
            let tx = session
                .transaction(txid, &mut remaining)
                .map_err(unavailable)?;
            let spends = tx.input.iter().any(|input| input.previous_output == point);
            if txid != point.txid && !spends {
                continue;
            }
            let location = if height > 0 {
                let height = height as u64;
                let block = session
                    .indexed_block(&mut path, height)
                    .map_err(unavailable)?;
                if spends && path.median_time_past_at(height - 1).is_none() {
                    for (at, header) in session.header_window(height - 1).map_err(unavailable)? {
                        path.retain_indexed_header(at, header)
                            .map_err(unavailable)?;
                    }
                }
                TransactionLocation::Confirmed {
                    block,
                    confirmations: tip.height - height + 1,
                }
            } else {
                TransactionLocation::Mempool
            };
            if txid == point.txid {
                if tx
                    .output
                    .get(point.vout as usize)
                    .is_none_or(|output| output.script_pubkey.as_script() != script)
                {
                    return Err(LookupFailure::WrongChain);
                }
                funding = Some(TransactionObservation {
                    transaction: tx,
                    location,
                    tip: tip.clone(),
                });
            } else {
                if spender.is_some() {
                    return Err(LookupFailure::Stale);
                }
                let observation = TransactionObservation {
                    transaction: tx,
                    location,
                    tip: tip.clone(),
                };
                spender = Some(SpendingObservation::from_transaction(point, observation)?);
            }
        }
        let mut current = session.history(script, tip.height).map_err(unavailable)?;
        current.sort_unstable();
        history.sort_unstable();
        // The unspent list is read before the history, so the whole list must
        // stay the same for both reads to describe one script state.
        let mut listed_again = session.unspent(script, tip.height).map_err(unavailable)?;
        listed.sort_unstable();
        listed_again.sort_unstable();
        let (tip_height, observed) = session.tip().map_err(unavailable)?;
        if current != history
            || listed_again != listed
            || tip_height != tip.height
            || observed.block_hash().to_string() != tip.tip_hash
        {
            return Err(LookupFailure::Stale);
        }
        if let Some((height, amount)) = unspent {
            if spender.is_some()
                || funding.as_ref().is_none_or(|row| {
                    let placed = match row.location {
                        TransactionLocation::Confirmed { confirmations, .. } => {
                            height == (tip.height - confirmations + 1) as i64
                        }
                        TransactionLocation::Mempool => height <= 0,
                        TransactionLocation::Orphaned { .. } => false,
                    };
                    !placed || row.transaction.output[point.vout as usize].value.to_sat() != amount
                })
            {
                return Err(LookupFailure::Stale);
            }
        }
        if spender.is_some() && funding.is_none() {
            return Err(LookupFailure::Unavailable);
        }
        Ok(ElectrumOutpointObservation {
            path,
            funding,
            spender,
            available: unspent.is_some(),
        })
    }

    pub fn observe_script_transaction(
        &self,
        txid: Txid,
        script: &Script,
    ) -> Result<TransactionPoll, LookupFailure> {
        let mut session = self.connect().map_err(unavailable)?;
        let mut path = self.read_path(&mut session, &[]).map_err(unavailable)?;
        let tip = path.tip_observation().clone();
        let find = |rows: &[(Txid, i64)]| {
            rows.iter()
                .find(|(id, _)| *id == txid)
                .map(|(_, height)| *height)
        };
        let seen = find(&session.history(script, tip.height).map_err(unavailable)?);
        let mut remaining = 16_000_000;
        let state = if let Some(height) = seen {
            let transaction = session
                .transaction(txid, &mut remaining)
                .map_err(unavailable)?;
            if height > 0 {
                session
                    .indexed_block(&mut path, height as u64)
                    .map_err(unavailable)?;
                let row = ElectrumIndexedTransaction {
                    height: height as u64,
                    transaction,
                };
                let inclusion = inclusion(&path, &row, txid)?;
                TransactionPollState::Confirmed {
                    observation: TransactionObservation {
                        transaction: row.transaction,
                        location: TransactionLocation::Confirmed {
                            block: inclusion.block_hash,
                            confirmations: inclusion.confirmations,
                        },
                        tip: tip.clone(),
                    },
                    inclusion,
                }
            } else {
                TransactionPollState::Mempool(TransactionObservation {
                    transaction,
                    location: TransactionLocation::Mempool,
                    tip: tip.clone(),
                })
            }
        } else {
            TransactionPollState::NotFound
        };
        if seen.is_none_or(|height| height <= 0)
            && find(&session.history(script, tip.height).map_err(unavailable)?) != seen
        {
            return Err(LookupFailure::Stale);
        }
        if let TransactionPollState::Mempool(observation) = &state {
            if session
                .transaction(txid, &mut remaining)
                .map_err(unavailable)?
                != observation.transaction
            {
                return Err(LookupFailure::Stale);
            }
        }
        let (tip_height, observed) = session.tip().map_err(unavailable)?;
        if tip_height != tip.height || observed.block_hash().to_string() != tip.tip_hash {
            return Err(LookupFailure::Stale);
        }
        Ok(TransactionPoll { path, state })
    }

    pub fn confirmed_transaction_at(
        &self,
        txid: Txid,
        height: u64,
        expected_tip: bitcoin::BlockHash,
    ) -> Result<TransactionObservation, Error> {
        if height == 0 || height > MAX_TIP_HEIGHT {
            return Err(Error::Config);
        }
        let mut session = self.connect()?;
        let path = self.read_path(&mut session, &[height])?;
        let tip = path.tip_observation();
        if path.block_hash_at(tip.height) != Some(expected_tip) {
            return Err(Error::Chain);
        }
        let block = path.block_hash_at(height).ok_or(Error::Chain)?;
        let placement = session.call("blockchain.transaction.get_merkle", json!([txid, height]))?;
        if placement["block_height"].as_u64() != Some(height)
            || placement["pos"]
                .as_u64()
                .is_none_or(|position| position > u64::from(u32::MAX))
        {
            return Err(Error::Response);
        }
        let mut remaining = 16_000_000;
        let transaction = session.transaction(txid, &mut remaining)?;
        let (at, header) = session.tip()?;
        if at != tip.height || header.block_hash() != expected_tip {
            return Err(Error::Chain);
        }
        Ok(TransactionObservation {
            transaction,
            location: TransactionLocation::Confirmed {
                block,
                confirmations: tip.height - height + 1,
            },
            tip: tip.clone(),
        })
    }

    pub fn observe_script_mempool(
        &self,
        script: &Script,
    ) -> Result<ElectrumScriptMempool, LookupFailure> {
        let mut session = self.connect().map_err(unavailable)?;
        let path = self.read_path(&mut session, &[]).map_err(unavailable)?;
        let tip = path.tip_observation();
        let mut remaining = 16_000_000;
        let mut read = || {
            let mut history = session.history(script, tip.height).map_err(unavailable)?;
            history.sort_unstable();
            history
                .into_iter()
                .filter(|(_, height)| *height <= 0)
                .map(|(txid, height)| {
                    session
                        .transaction(txid, &mut remaining)
                        .map(|transaction| (height, transaction))
                        .map_err(unavailable)
                })
                .collect::<Result<Vec<_>, _>>()
        };
        let transactions = read()?;
        if read()? != transactions {
            return Err(LookupFailure::Stale);
        }
        let (height, header) = session.tip().map_err(unavailable)?;
        if height != tip.height || header.block_hash().to_string() != tip.tip_hash {
            return Err(LookupFailure::Stale);
        }
        Ok(ElectrumScriptMempool {
            tip: tip.clone(),
            transactions: transactions
                .into_iter()
                .map(|(_, transaction)| transaction)
                .collect(),
        })
    }

    pub fn broadcast_signed(
        &self,
        transaction: &Transaction,
        expected: &TipObservation,
        persist_attempt: impl FnOnce(Txid, Wtxid) -> Result<(), Error>,
    ) -> Result<BroadcastOutcome, Error> {
        if expected.profile != self.bound_runtime_profile_id()
            || expected.source != ObservationSource::Electrum
            || expected.height < self.profile.anchor_height()
        {
            return Err(Error::Chain);
        }
        let bytes = serialize(transaction);
        let mut seen = HashSet::new();
        if bytes.len() > 400_000
            || transaction.input.is_empty()
            || transaction.output.is_empty()
            || transaction.input.iter().any(|input| {
                input.previous_output.is_null()
                    || !seen.insert(input.previous_output)
                    || input.script_sig.is_empty() && input.witness.is_empty()
            })
            || transaction
                .output
                .iter()
                .try_fold(0_u64, |sum, output| sum.checked_add(output.value.to_sat()))
                .is_none_or(|total| total > Amount::MAX_MONEY.to_sat())
        {
            return Err(Error::Response);
        }
        let mut session = self.connect()?;
        self.observe_anchor(&mut session)?;
        let pinned = session.tip()?;
        if pinned.0 != expected.height || pinned.1.block_hash().to_string() != expected.tip_hash {
            return Err(Error::Chain);
        }
        let txid = transaction.compute_txid();
        persist_attempt(txid, transaction.compute_wtxid())?;
        if session.tip()? != pinned {
            return Err(Error::Chain);
        }
        let result = session.call(
            "blockchain.transaction.broadcast",
            json!([hex::encode(bytes)]),
        );
        Ok(if result.is_ok_and(|receipt| receipt == txid.to_string()) {
            BroadcastOutcome::Accepted { txid }
        } else {
            BroadcastOutcome::Unknown { txid }
        })
    }

    pub fn broadcast_regtest_cancel(
        &self,
        raw: &str,
        txid: Txid,
        wtxid: Wtxid,
        fee_sat: &str,
        expected_tip: bitcoin::BlockHash,
    ) -> Result<BroadcastOutcome, Error> {
        let fee = checked_submission_fee(fee_sat)?;
        let tx = canonical_transaction(raw, 800_000)?;
        let [output] = tx.output.as_slice() else {
            return Err(Error::Config);
        };
        if tx.compute_txid() != txid
            || tx.compute_wtxid() != wtxid
            || tx.version != bitcoin::transaction::Version::TWO
            || tx.lock_time != bitcoin::absolute::LockTime::ZERO
            || !(1..=32).contains(&tx.input.len())
            || !output.script_pubkey.is_p2wpkh()
            || output.value.to_sat() < 546
        {
            return Err(Error::Config);
        }
        let mut inputs = HashSet::new();
        let mut sighashes = SighashCache::new(&tx);
        let secp = Secp256k1::verification_only();
        let (mut total, mut owner_return, mut tip) = (0u64, false, None);
        for (index, input) in tx.input.iter().enumerate() {
            let point = input.previous_output;
            if !inputs.insert(point) || input.sequence != bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME
            {
                return Err(Error::Config);
            }
            let (sig, key, script) = regtest_p2wpkh_witness(input)?;
            let observed = self
                .observe_script_outpoint_at(point, &script, Some(expected_tip))
                .map_err(|_| Error::Chain)?;
            let source = observed.funding.ok_or(Error::Chain)?;
            let TransactionLocation::Confirmed { confirmations, .. } = source.location else {
                return Err(Error::Chain);
            };
            if !observed.available
                || observed.spender.is_some()
                || source.transaction.is_coinbase() && confirmations < 100
            {
                return Err(Error::Chain);
            }
            let amount = source.transaction.output[point.vout as usize].value;
            let digest = sighashes
                .p2wpkh_signature_hash(index, &script, amount, sig.sighash_type)
                .map_err(|_| Error::Response)?;
            secp.verify_ecdsa(
                &Message::from_digest(digest.to_byte_array()),
                &sig.signature,
                &key.0,
            )
            .map_err(|_| Error::Response)?;
            total = total
                .checked_add(amount.to_sat())
                .filter(|n| *n <= Amount::MAX_MONEY.to_sat())
                .ok_or(Error::Chain)?;
            owner_return |= output.script_pubkey == script;
            tip = Some(observed.path.tip_observation().clone());
        }
        if !owner_return || total.checked_sub(output.value.to_sat()) != Some(fee) {
            return Err(Error::Chain);
        }
        self.broadcast_signed(&tx, &tip.ok_or(Error::Chain)?, |id, witness| {
            if id == txid && witness == wtxid {
                Ok(())
            } else {
                Err(Error::Chain)
            }
        })
    }

    pub fn broadcast_regtest_cpfp(
        &self,
        raw: &str,
        txid: Txid,
        wtxid: Wtxid,
        parent_wtxid: Wtxid,
        fee_sat: &str,
        expected_tip: bitcoin::BlockHash,
    ) -> Result<BroadcastOutcome, Error> {
        let fee = checked_submission_fee(fee_sat)?;
        let tx = canonical_transaction(raw, 800_000)?;
        let ([input], [output]) = (tx.input.as_slice(), tx.output.as_slice()) else {
            return Err(Error::Config);
        };
        let point = input.previous_output;
        let (sig, key, script) = regtest_p2wpkh_witness(input)?;
        if tx.compute_txid() != txid
            || tx.compute_wtxid() != wtxid
            || tx.version != bitcoin::transaction::Version::TWO
            || tx.lock_time != bitcoin::absolute::LockTime::ZERO
            || point.vout != 1
            || input.sequence != bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME
            || output.script_pubkey != script
            || output.value.to_sat() < 546
        {
            return Err(Error::Config);
        }
        let observe_change = || {
            let observation = self
                .observe_script_outpoint_at(point, &script, Some(expected_tip))
                .map_err(|_| Error::Chain)?;
            let source = observation.funding.ok_or(Error::Chain)?;
            if !observation.available
                || observation.spender.is_some()
                || source.location != TransactionLocation::Mempool
                || source.transaction.compute_wtxid() != parent_wtxid
            {
                return Err(Error::Chain);
            }
            Ok((source.transaction, observation.path))
        };
        let (parent, _) = observe_change()?;
        if !(1..=32).contains(&parent.input.len())
            || parent.output.len() != 2
            || !parent.output[0].script_pubkey.is_p2wsh()
        {
            return Err(Error::Config);
        }
        let amount = parent.output[1].value;
        if amount.to_sat().checked_sub(output.value.to_sat()) != Some(fee) {
            return Err(Error::Chain);
        }
        let digest = SighashCache::new(&tx)
            .p2wpkh_signature_hash(0, &script, amount, sig.sighash_type)
            .map_err(|_| Error::Response)?;
        Secp256k1::verification_only()
            .verify_ecdsa(
                &Message::from_digest(digest.to_byte_array()),
                &sig.signature,
                &key.0,
            )
            .map_err(|_| Error::Response)?;
        let mut seen = HashSet::new();
        for input in &parent.input {
            if !seen.insert(input.previous_output) {
                return Err(Error::Config);
            }
            let (_, _, input_script) = regtest_p2wpkh_witness(input)?;
            let observed = self
                .observe_script_outpoint_at(
                    input.previous_output,
                    &input_script,
                    Some(expected_tip),
                )
                .map_err(|_| Error::Chain)?;
            let source = observed.funding.ok_or(Error::Chain)?;
            let TransactionLocation::Confirmed { confirmations, .. } = source.location else {
                return Err(Error::Chain);
            };
            if observed.available
                || source.transaction.is_coinbase() && confirmations < 100
                || observed.spender.is_none_or(|spend| {
                    spend.transaction.location != TransactionLocation::Mempool
                        || spend.transaction.transaction != parent
                })
            {
                return Err(Error::Chain);
            }
        }
        let (_, path) = observe_change()?;
        self.broadcast_signed(&tx, path.tip_observation(), |id, witness| {
            if id == txid && witness == wtxid {
                Ok(())
            } else {
                Err(Error::Chain)
            }
        })
    }

    pub fn broadcast_regtest_htlc_spend(
        &self,
        raw: &str,
        txid: Txid,
        wtxid: Wtxid,
        fee_sat: &str,
        expected_tip: bitcoin::BlockHash,
        refund: bool,
    ) -> Result<BroadcastOutcome, Error> {
        let fee = checked_submission_fee(fee_sat)?;
        let (transaction, htlc) = checked_htlc_tx(raw, refund)?;
        if transaction.compute_txid() != txid || transaction.compute_wtxid() != wtxid {
            return Err(Error::Config);
        }
        let point = transaction.input[0].previous_output;
        let observed = self
            .observe_script_outpoint_at(point, &htlc.script_pubkey(), Some(expected_tip))
            .map_err(|_| Error::Chain)?;
        let tip = observed.path.tip_observation();
        if !observed.available || refund && !htlc.refund_available(tip.mtp) {
            return Err(Error::Chain);
        }
        let funding = observed.funding.ok_or(Error::Chain)?;
        if !matches!(funding.location, TransactionLocation::Confirmed { .. }) {
            return Err(Error::Chain);
        }
        let funding = funding.transaction;
        let prevout = funding
            .output
            .get(point.vout as usize)
            .ok_or(Error::Chain)?;
        if funding.is_coinbase()
            || prevout
                .value
                .to_sat()
                .checked_sub(transaction.output[0].value.to_sat())
                != Some(fee)
        {
            return Err(Error::Chain);
        }
        htlc.verify_signed_spend(&transaction, point, prevout, refund)
            .map_err(|_| Error::Response)?;
        self.broadcast_signed(&transaction, tip, |id, witness| {
            if id == txid && witness == wtxid {
                Ok(())
            } else {
                Err(Error::Chain)
            }
        })
    }

    fn scan_script_range(
        &self,
        target: ScriptTarget<'_>,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ElectrumScriptHistory, LookupFailure> {
        if profile != self.bound_runtime_profile_id() {
            return Err(LookupFailure::WrongChain);
        }
        if !(1..=128).contains(&max_blocks) {
            return Err(LookupFailure::Unavailable);
        }
        let mut session = self.connect().map_err(unavailable)?;
        let previous_height = previous.map(|path| path.tip_observation().height);
        let mut path = self
            .read_path(&mut session, previous_height.as_slice())
            .map_err(unavailable)?;
        if let Some(previous) = previous {
            let old = previous.tip_observation();
            if old.profile != profile || old.source != ObservationSource::Electrum {
                return Err(LookupFailure::WrongChain);
            }
            if previous.transition_to(&path).is_err() {
                return Err(LookupFailure::Stale);
            }
            for (&at, &header) in previous.indexed_headers() {
                path.retain_indexed_header(at, header)
                    .map_err(unavailable)?;
            }
        }
        let tip = path.tip_observation().clone();
        let next_height = (tip.height + 1).max(from_height);
        let mut remaining = 16_000_000;
        let owned;
        let script = match target {
            ScriptTarget::Script {
                script,
                expected_tip,
            } => {
                if let Some(expected) = expected_tip {
                    if path.block_hash_at(tip.height) != Some(expected) || from_height > tip.height
                    {
                        return Err(LookupFailure::Stale);
                    }
                }
                script
            }
            ScriptTarget::Spends(outpoint) => {
                owned = session
                    .transaction(outpoint.txid, &mut remaining)
                    .map_err(unavailable)?;
                &owned
                    .output
                    .get(outpoint.vout as usize)
                    .ok_or(LookupFailure::NotFound)?
                    .script_pubkey
            }
        };
        if script.is_empty() || script.len() > 10_000 {
            return Err(LookupFailure::Unavailable);
        }
        let transactions = self
            .read_confirmed_script(
                &mut session,
                script,
                from_height..next_height,
                tip.height,
                &mut remaining,
            )
            .map_err(unavailable)?;
        for row in &transactions {
            session
                .indexed_block(&mut path, row.height)
                .map_err(unavailable)?;
        }
        let (tip_height, current) = session.tip().map_err(unavailable)?;
        if tip_height != tip.height || current.block_hash().to_string() != tip.tip_hash {
            return Err(LookupFailure::Stale);
        }
        Ok(ElectrumScriptHistory {
            path,
            next_height,
            transactions,
        })
    }

    fn read_confirmed_script(
        &self,
        session: &mut ElectrumSession,
        script: &Script,
        heights: std::ops::Range<u64>,
        tip_height: u64,
        remaining: &mut usize,
    ) -> Result<Vec<ElectrumIndexedTransaction>, Error> {
        let rows = session.history(script, tip_height)?;
        let mut transactions = Vec::with_capacity(rows.len());
        for (txid, height) in rows {
            if height <= 0 || !heights.contains(&(height as u64)) {
                continue;
            }
            let transaction = session.transaction(txid, remaining)?;
            transactions.push(ElectrumIndexedTransaction {
                height: height as u64,
                transaction,
            });
        }
        transactions.sort_by_key(|row| row.height);
        Ok(transactions)
    }

    fn read_path(
        &self,
        session: &mut ElectrumSession,
        heights: &[u64],
    ) -> Result<RegtestHeaderPath, Error> {
        let (height, tip) = session.tip()?;
        if height < self.profile.anchor_height() {
            return Err(Error::Chain);
        }
        let anchor_height = self.profile.anchor_height();
        let anchor = self.observe_anchor(session)?;
        let mut headers = session.header_window(height)?;
        if headers
            .insert(anchor_height, anchor)
            .is_some_and(|seen| seen != anchor)
        {
            return Err(Error::Chain);
        }
        for &at in heights {
            if at <= height && !headers.contains_key(&at) {
                headers.insert(at, session.header(at)?);
            }
        }
        if session.tip()? != (height, tip) {
            return Err(Error::Chain);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Response)?
            .as_secs();
        RegtestHeaderPath::from_electrum(height, tip, headers, &self.profile, now)
    }

    fn connect(&self) -> Result<ElectrumSession, Error> {
        let addresses = (self.host.as_str(), self.port)
            .to_socket_addrs()
            .map_err(|_| Error::Transport)?;
        let socket = addresses
            .take(4)
            .find_map(|address| TcpStream::connect_timeout(&address, TIMEOUT).ok())
            .ok_or(Error::Transport)?;
        socket
            .set_read_timeout(Some(TIMEOUT))
            .map_err(|_| Error::Transport)?;
        socket
            .set_write_timeout(Some(TIMEOUT))
            .map_err(|_| Error::Transport)?;
        let connection: Box<dyn ElectrumStream> = if let Some(config) = &self.tls {
            let server = ServerName::try_from(self.host.clone()).map_err(|_| Error::Config)?;
            let tls =
                ClientConnection::new(config.clone(), server).map_err(|_| Error::Transport)?;
            Box::new(StreamOwned::new(tls, socket))
        } else {
            Box::new(socket)
        };
        let mut session = ElectrumSession {
            reader: BufReader::new(connection),
            last_id: 0,
            deadline: std::time::Instant::now() + SESSION_DEADLINE,
        };
        let version = session.call("server.version", json!(["Atomicswap", ["1.4", "1.7"]]))?;
        if !matches!(
            version[1].as_str(),
            Some("1.4" | "1.4.1" | "1.4.2" | "1.4.3" | "1.5" | "1.6" | "1.7")
        ) {
            return Err(Error::Response);
        }
        Ok(session)
    }
}

impl RegtestScriptSource for ElectrumBackend {
    fn observe_regtest_header_path(
        &self,
        profile: &str,
    ) -> Result<RegtestHeaderPath, LookupFailure> {
        self.observe_regtest_headers_at(profile, &[])
    }

    fn observe_regtest_headers_at(
        &self,
        profile: &str,
        heights: &[u64],
    ) -> Result<RegtestHeaderPath, LookupFailure> {
        if profile != self.bound_runtime_profile_id() {
            return Err(LookupFailure::WrongChain);
        }
        if heights.len() > 128 {
            return Err(LookupFailure::Unavailable);
        }
        self.connect()
            .and_then(|mut session| self.read_path(&mut session, heights))
            .map_err(|error| match error {
                Error::Chain => LookupFailure::WrongChain,
                _ => LookupFailure::Unavailable,
            })
    }

    fn scan_confirmed_script(
        &self,
        script: &Script,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ConfirmedScriptScan, LookupFailure> {
        let ElectrumScriptHistory {
            path,
            next_height,
            transactions,
        } = self.scan_script_range(
            ScriptTarget::Script {
                script,
                expected_tip: None,
            },
            from_height,
            max_blocks,
            previous,
            profile,
        )?;
        let mut matches = Vec::new();
        for row in transactions {
            let txid = row.transaction.compute_txid();
            for (vout, output) in row
                .transaction
                .output
                .iter()
                .enumerate()
                .filter(|(_, output)| output.script_pubkey.as_script() == script)
            {
                if matches.len() >= 256 {
                    return Err(LookupFailure::Unavailable);
                }
                matches.push(ScriptOutputMatch {
                    outpoint: OutPoint::new(
                        txid,
                        vout.try_into().map_err(|_| LookupFailure::Unavailable)?,
                    ),
                    value_sat: output.value.to_sat(),
                    inclusion: inclusion(&path, &row, txid)?,
                });
            }
        }
        Ok(ConfirmedScriptScan {
            path,
            next_height,
            matches,
        })
    }

    fn scan_confirmed_spends(
        &self,
        outpoint: OutPoint,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ConfirmedSpendScan, LookupFailure> {
        let ElectrumScriptHistory {
            path,
            next_height,
            transactions,
        } = self.scan_script_range(
            ScriptTarget::Spends(outpoint),
            from_height,
            max_blocks,
            previous,
            profile,
        )?;
        let mut matches = Vec::new();
        for row in transactions {
            if !row
                .transaction
                .input
                .iter()
                .any(|input| input.previous_output == outpoint)
            {
                continue;
            }
            if !matches.is_empty() {
                return Err(LookupFailure::Unavailable);
            }
            let inclusion = inclusion(&path, &row, row.transaction.compute_txid())?;
            let observation = TransactionObservation {
                transaction: row.transaction,
                location: TransactionLocation::Confirmed {
                    block: inclusion.block_hash,
                    confirmations: inclusion.confirmations,
                },
                tip: path.tip_observation().clone(),
            };
            matches.push(ConfirmedSpendMatch {
                spending: SpendingObservation::from_transaction(outpoint, observation)?,
                inclusion,
            });
        }
        Ok(ConfirmedSpendScan {
            path,
            next_height,
            matches,
        })
    }
}

trait ElectrumStream: Read + Write {}
impl<T: Read + Write> ElectrumStream for T {}

struct ElectrumSession {
    reader: BufReader<Box<dyn ElectrumStream>>,
    last_id: u64,
    deadline: std::time::Instant,
}

impl ElectrumSession {
    fn coinbase(&mut self, height: u64, remaining: &mut usize) -> Result<Transaction, Error> {
        let result = self.call(
            "blockchain.transaction.id_from_pos",
            json!([height, 0, false]),
        )?;
        let text = result.as_str().ok_or(Error::Response)?;
        let id = Txid::from_str(text).map_err(|_| Error::Response)?;
        if id.to_string() != text {
            return Err(Error::Response);
        }
        let tx = self.transaction(id, remaining)?;
        if !tx.is_coinbase() {
            return Err(Error::Chain);
        }
        Ok(tx)
    }

    fn header(&mut self, height: u64) -> Result<Header, Error> {
        decode_header(&self.call("blockchain.block.header", json!([height]))?)
    }

    fn header_window(&mut self, height: u64) -> Result<BTreeMap<u64, Header>, Error> {
        let start = height.saturating_sub(10);
        let count = height - start + 1;
        let result = self.call("blockchain.block.headers", json!([start, count]))?;
        let encoded = result["hex"].as_str().ok_or(Error::Response)?;
        if result["count"].as_u64() != Some(count)
            || encoded.len() != count as usize * Header::SIZE * 2
        {
            return Err(Error::Response);
        }
        let bytes = hex::decode(encoded).map_err(|_| Error::Response)?;
        (start..=height)
            .zip(bytes.chunks_exact(Header::SIZE))
            .map(|(at, raw)| Ok((at, deserialize(raw).map_err(|_| Error::Response)?)))
            .collect()
    }

    fn indexed_block(
        &mut self,
        path: &mut RegtestHeaderPath,
        height: u64,
    ) -> Result<bitcoin::BlockHash, Error> {
        if let Some(block) = path.block_hash_at(height) {
            return Ok(block);
        }
        let header = self.header(height)?;
        path.retain_indexed_header(height, header)?;
        Ok(header.block_hash())
    }

    fn unspent(
        &mut self,
        script: &Script,
        tip_height: u64,
    ) -> Result<Vec<(OutPoint, i64, u64)>, Error> {
        let result = self.call(
            "blockchain.scripthash.listunspent",
            json!([electrum_script_hash(script)]),
        )?;
        let rows = result.as_array().ok_or(Error::Response)?;
        if rows.len() > MAX_SCRIPT_ROWS {
            return Err(Error::HistoryTooLarge);
        }
        let mut seen = HashSet::with_capacity(rows.len());
        rows.iter()
            .map(|row| {
                let text = row["tx_hash"].as_str().ok_or(Error::Response)?;
                let txid = Txid::from_str(text).map_err(|_| Error::Response)?;
                let vout = row["tx_pos"]
                    .as_u64()
                    .and_then(|vout| u32::try_from(vout).ok())
                    .ok_or(Error::Response)?;
                let point = OutPoint::new(txid, vout);
                if txid.to_string() != text || !seen.insert(point) {
                    return Err(Error::Response);
                }
                Ok((
                    point,
                    row["height"]
                        .as_i64()
                        .filter(|height| (-1..=tip_height as i64).contains(height))
                        .ok_or(Error::Response)?,
                    row["value"]
                        .as_u64()
                        .filter(|value| *value <= Amount::MAX_MONEY.to_sat())
                        .ok_or(Error::Response)?,
                ))
            })
            .collect()
    }

    fn history(&mut self, script: &Script, tip_height: u64) -> Result<Vec<(Txid, i64)>, Error> {
        if script.is_empty() || script.len() > 10_000 {
            return Err(Error::Config);
        }
        let mut hash = sha256::Hash::hash(script.as_bytes()).to_byte_array();
        hash.reverse();
        let result = self.call(
            "blockchain.scripthash.get_history",
            json!([hex::encode(hash)]),
        )?;
        let rows = result.as_array().ok_or(Error::Response)?;
        if rows.len() > MAX_SCRIPT_ROWS {
            return Err(Error::HistoryTooLarge);
        }
        let mut seen = HashSet::with_capacity(rows.len());
        rows.iter()
            .map(|row| {
                let text = row["tx_hash"].as_str().ok_or(Error::Response)?;
                let txid = Txid::from_str(text).map_err(|_| Error::Response)?;
                let height = row["height"]
                    .as_i64()
                    .filter(|height| (-1..=tip_height as i64).contains(height))
                    .ok_or(Error::Response)?;
                if txid.to_string() != text || !seen.insert(txid) {
                    return Err(Error::Response);
                }
                Ok((txid, height))
            })
            .collect()
    }

    fn transaction(&mut self, txid: Txid, remaining: &mut usize) -> Result<Transaction, Error> {
        let result = self.call("blockchain.transaction.get", json!([txid]))?;
        let encoded = result
            .as_str()
            .filter(|raw| (20..=8_000_000).contains(&raw.len()))
            .ok_or(Error::Response)?;
        *remaining = remaining
            .checked_sub(encoded.len())
            .ok_or(Error::HistoryTooLarge)?;
        let transaction: Transaction =
            deserialize(&hex::decode(encoded).map_err(|_| Error::Response)?)
                .map_err(|_| Error::Response)?;
        if transaction.compute_txid() != txid {
            return Err(Error::Response);
        }
        Ok(transaction)
    }

    fn tip(&mut self) -> Result<(u64, Header), Error> {
        let result = self.call("blockchain.headers.subscribe", json!([]))?;
        let height = result["height"]
            .as_u64()
            .filter(|height| *height <= MAX_TIP_HEIGHT)
            .ok_or(Error::Response)?;
        Ok((height, decode_header(&result["hex"])?))
    }

    fn call(&mut self, method: &str, params: Value) -> Result<Value, Error> {
        self.last_id += 1;
        let request = json!({"jsonrpc":"2.0","id":self.last_id,"method":method,"params":params});
        self.reader
            .get_mut()
            .write_all(format!("{request}\n").as_bytes())
            .map_err(|_| Error::Transport)?;
        self.reader
            .get_mut()
            .flush()
            .map_err(|_| Error::Transport)?;
        let (limit, oversized) = match method {
            "blockchain.transaction.get" => (8_004_096, Error::Response),
            "blockchain.scripthash.get_history" | "blockchain.scripthash.listunspent" => {
                (8_004_096, Error::HistoryTooLarge)
            }
            _ => (65_536, Error::Response),
        };
        for _ in 0..16 {
            let mut line = Vec::new();
            while line.len() as u64 <= limit && line.last() != Some(&b'\n') {
                if std::time::Instant::now() >= self.deadline {
                    return Err(Error::Transport);
                }
                let available = self.reader.fill_buf().map_err(|_| Error::Transport)?;
                if available.is_empty() {
                    break;
                }
                let used = available
                    .iter()
                    .position(|byte| *byte == b'\n')
                    .map_or(available.len(), |at| at + 1);
                line.extend_from_slice(&available[..used]);
                self.reader.consume(used);
            }
            if line.len() as u64 > limit {
                return Err(oversized);
            }
            if line.last() != Some(&b'\n') {
                return Err(Error::Response);
            }
            let reply: Value = serde_json::from_slice(&line).map_err(|_| Error::Response)?;
            if reply["id"].as_u64() == Some(self.last_id) {
                if !reply["error"].is_null() {
                    return Err(Error::Response);
                }
                return reply.get("result").cloned().ok_or(Error::Response);
            }
            if !reply["id"].is_null() || reply["method"] != "blockchain.headers.subscribe" {
                break;
            }
        }
        Err(Error::Response)
    }
}

fn electrum_script_hash(script: &Script) -> String {
    let mut hash = sha256::Hash::hash(script.as_bytes()).to_byte_array();
    hash.reverse();
    hex::encode(hash)
}

fn decode_header(value: &Value) -> Result<Header, Error> {
    let raw = value
        .as_str()
        .filter(|encoded| encoded.len() == Header::SIZE * 2)
        .ok_or(Error::Response)?;
    let bytes = hex::decode(raw).map_err(|_| Error::Response)?;
    deserialize(&bytes).map_err(|_| Error::Response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, io::Cursor, rc::Rc};

    struct RecordingStream {
        writes: Rc<RefCell<Vec<Vec<u8>>>>,
        reply: Cursor<Vec<u8>>,
    }

    impl Read for RecordingStream {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.reply.read(buf)
        }
    }

    impl Write for RecordingStream {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.writes.borrow_mut().push(buf.to_vec());
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    struct DrippingStream(Rc<RefCell<usize>>);

    impl Read for DrippingStream {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            std::thread::sleep(Duration::from_millis(1));
            *self.0.borrow_mut() += 1;
            buf[0] = b'x';
            Ok(1)
        }
    }

    impl Write for DrippingStream {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_dripping_server_cannot_hold_a_session_past_its_deadline() {
        let reads = Rc::new(RefCell::new(0));
        let mut session = ElectrumSession {
            reader: BufReader::new(Box::new(DrippingStream(reads.clone()))),
            last_id: 0,
            deadline: std::time::Instant::now() + Duration::from_millis(50),
        };
        assert!(matches!(
            session.call("server.version", json!([])),
            Err(Error::Transport)
        ));
        assert!(*reads.borrow() < 1_000);
    }

    #[test]
    fn each_request_line_is_written_at_once() {
        let writes = Rc::new(RefCell::new(Vec::new()));
        let reply = json!({"jsonrpc":"2.0","id":1,"result":["server","1.4"]});
        let stream = RecordingStream {
            writes: writes.clone(),
            reply: Cursor::new(format!("{reply}\n").into_bytes()),
        };
        let mut session = ElectrumSession {
            reader: BufReader::new(Box::new(stream)),
            last_id: 0,
            deadline: std::time::Instant::now() + Duration::from_secs(5),
        };
        let version = session
            .call("server.version", json!(["Atomicswap", ["1.4", "1.7"]]))
            .unwrap();
        assert_eq!(version[1], "1.4");
        let writes = writes.borrow();
        // Split writes wait for a delayed ACK under Nagle (about 40 ms per call on Linux).
        assert_eq!(writes.len(), 1);
        assert!(writes[0].ends_with(b"\n"));
        let request: Value = serde_json::from_slice(&writes[0]).unwrap();
        assert_eq!(
            request,
            json!({"jsonrpc":"2.0","id":1,"method":"server.version","params":["Atomicswap",["1.4","1.7"]]})
        );
    }
}
