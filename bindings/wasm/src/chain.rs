use crate::{
    network::{self, MAX_HEADER_PAGE},
    script_scan::BrowserSignetScriptScan,
    swap::integer,
};
use bitcoin::{block::Header, BlockHash, OutPoint, Transaction, TxMerkleNode, Txid};
use purity_chain_backends::{
    ChainKind, InclusionProof, IsolationInclusion, PublicNetwork, RegtestHeaderPath,
    RegtestRuntimeProfile, SignetHeaderPath, SignetIndexedIsolationRequest, SignetInputIsolation,
    VerifiedOutpointScan, MAX_SIGNET_ANCESTRY_SPENDS,
};
use serde::Deserialize;
use serde_json::json;
use std::str::FromStr;
use wasm_bindgen::prelude::*;

pub(super) fn public_signet_chain(chain: &str) -> Result<ChainKind, JsValue> {
    match chain {
        "bitcoin" => Ok(ChainKind::Bitcoin),
        "purity" => Ok(ChainKind::Purity),
        _ => Err(JsValue::from_str("unsupported Signet chain")),
    }
}

/// The `merkle` object of a confirmed mainnet row.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ElectrumMerkle {
    position: String,
    branch: Vec<TxMerkleNode>,
    coinbase: Option<ElectrumCoinbase>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumCoinbase {
    tx_hex: String,
    branch: Vec<TxMerkleNode>,
}

impl ElectrumMerkle {
    pub(super) fn proof(&self) -> Result<InclusionProof, JsValue> {
        let coinbase = self.coinbase.as_ref().map(|first| {
            let transaction = crate::transactions::transaction(&first.tx_hex)?;
            Ok::<_, JsValue>((transaction, first.branch.clone()))
        });
        Ok(InclusionProof {
            position: isolation_vout(&self.position)?,
            branch: self.branch.clone(),
            coinbase: coinbase.transpose()?,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumIsolationInput {
    root_height: String,
    root_vout: String,
    intended_coinbase: String,
    opposite_coinbase: String,
    ancestry: Vec<ElectrumAncestrySpend>,
    outpoint_txid: String,
    outpoint_vout: String,
    intended_min_depth: String,
    opposite_min_depth: String,
    intended_max_age_seconds: String,
    opposite_max_age_seconds: String,
    intended_merkle: Option<ElectrumMerkle>,
    opposite_merkle: Option<ElectrumMerkle>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumAncestrySpend {
    height: String,
    position: String,
    txid: String,
    tx_hex: String,
    next_vout: String,
    merkle: Option<ElectrumMerkle>,
}

fn require_network(network: PublicNetwork) -> Result<(), JsValue> {
    if network::selected() != network {
        return Err(JsValue::from_str("evidence is for another public network"));
    }
    Ok(())
}

fn isolation_vout(text: &str) -> Result<u32, JsValue> {
    u32::try_from(integer(text)?).map_err(|_| JsValue::from_str("Signet vout overflow"))
}

fn isolation_txid(text: &str) -> Result<Txid, JsValue> {
    bytes(text, 32)?;
    Txid::from_str(text).map_err(|_| JsValue::from_str("invalid Signet txid"))
}

fn verify_indexed_signet_isolation(
    intended: &SignetHeaderPath,
    opposite: &SignetHeaderPath,
    now_utc: &str,
    request_json: &str,
) -> Result<(u64, SignetInputIsolation), JsValue> {
    let invalid = || JsValue::from_str("invalid Electrum isolation evidence");
    let request: ElectrumIsolationInput =
        serde_json::from_str(request_json).map_err(|_| invalid())?;
    if request.ancestry.len() > MAX_SIGNET_ANCESTRY_SPENDS {
        return Err(invalid());
    }
    let mut steps = Vec::with_capacity(request.ancestry.len());
    let mut proofs = Vec::new();
    for step in request.ancestry {
        let tx = crate::transactions::transaction(&step.tx_hex)?;
        if tx.compute_txid() != isolation_txid(&step.txid)? {
            return Err(invalid());
        }
        if let Some(merkle) = step.merkle {
            proofs.push(merkle.proof()?);
        }
        steps.push((
            integer(&step.height)?,
            isolation_vout(&step.position)?,
            tx,
            isolation_vout(&step.next_vout)?,
        ));
    }
    let ancestry = steps
        .iter()
        .map(|(height, position, tx, next)| (*height, *position, tx, *next))
        .collect::<Vec<_>>();
    let coinbases = match (request.intended_merkle, request.opposite_merkle) {
        (None, None) if proofs.is_empty() => None,
        (Some(intended), Some(opposite)) => Some((intended.proof()?, opposite.proof()?)),
        _ => return Err(invalid()),
    };
    let root_height = integer(&request.root_height)?;
    let proof = intended
        .verify_indexed_input_isolation(
            opposite,
            SignetIndexedIsolationRequest {
                root_height,
                root_vout: isolation_vout(&request.root_vout)?,
                intended_coinbase: &crate::transactions::transaction(&request.intended_coinbase)?,
                opposite_coinbase: &crate::transactions::transaction(&request.opposite_coinbase)?,
                ancestry: &ancestry,
                outpoint: OutPoint::new(
                    isolation_txid(&request.outpoint_txid)?,
                    isolation_vout(&request.outpoint_vout)?,
                ),
                policy: [
                    integer(&request.intended_min_depth)?,
                    integer(&request.opposite_min_depth)?,
                    integer(now_utc)?,
                    integer(&request.intended_max_age_seconds)?,
                    integer(&request.opposite_max_age_seconds)?,
                ],
                inclusion: coinbases
                    .as_ref()
                    .map(|(intended, opposite)| IsolationInclusion {
                        intended,
                        opposite,
                        ancestry: &proofs,
                    }),
            },
        )
        .map_err(|_| invalid())?;
    Ok((root_height, proof))
}

#[wasm_bindgen]
pub struct BrowserSignetHeaderPath {
    pub(super) chain: ChainKind,
    pub(super) path: SignetHeaderPath,
}

#[wasm_bindgen]
impl BrowserSignetHeaderPath {
    /// Authenticates retained headers through `height` against the headers of this instance.
    pub fn from_mainnet_window(
        chain: &str,
        height: &str,
        headers_hex: &str,
    ) -> Result<Self, JsValue> {
        let chain = public_signet_chain(chain)?;
        let raw = bytes(headers_hex, MAX_HEADER_PAGE * Header::SIZE)?;
        let start = (integer(height)? + 1).checked_sub((raw.len() / Header::SIZE) as u64);
        let path = start
            .ok_or(())
            .and_then(|start| {
                network::with_mainnet_headers(chain, |known| known.with_headers(start, &raw))
            })
            .map_err(|_| JsValue::from_str("mainnet headers do not connect to the known chain"))?;
        Ok(Self { chain, path })
    }

    /// Checks one confirmed row and returns its transaction ID.
    pub fn verify_inclusion(
        &self,
        height: &str,
        transaction_hex: &str,
        merkle_json: Option<String>,
    ) -> Result<String, JsValue> {
        let invalid = || JsValue::from_str("invalid transaction inclusion proof");
        let proof = merkle_json
            .map(|raw| {
                serde_json::from_str::<ElectrumMerkle>(&raw)
                    .map_err(|_| invalid())?
                    .proof()
            })
            .transpose()?;
        let transaction = crate::transactions::transaction(transaction_hex)?;
        self.path
            .check_inclusion(integer(height)?, &transaction, proof.as_ref())
            .map_err(|_| invalid())?;
        Ok(transaction.compute_txid().to_string())
    }

    pub fn from_electrum_headers(chain: &str, headers_hex: &str) -> Result<Self, JsValue> {
        require_network(PublicNetwork::Signet)?;
        let chain = public_signet_chain(chain)?;
        let raw = bytes(headers_hex, SignetHeaderPath::MAX_ELECTRUM_HEADERS * 80)?;
        let path = SignetHeaderPath::from_electrum_headers(chain, &raw)
            .map_err(|_| JsValue::from_str("invalid Electrum header observation"))?;
        Ok(Self { chain, path })
    }

    pub fn from_electrum_window(
        chain: &str,
        height: &str,
        headers_hex: &str,
    ) -> Result<Self, JsValue> {
        require_network(PublicNetwork::Signet)?;
        let chain = public_signet_chain(chain)?;
        let raw = bytes(headers_hex, 12 * Header::SIZE)?;
        let path = SignetHeaderPath::from_electrum_window(chain, integer(height)?, &raw)
            .map_err(|_| JsValue::from_str("invalid Electrum tip window"))?;
        Ok(Self { chain, path })
    }

    pub fn add_electrum_positions(&mut self, positions_json: &str) -> Result<(), JsValue> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Position {
            height: String,
            block_hash: String,
        }
        let invalid = || JsValue::from_str("invalid Electrum block positions");
        if positions_json.len() > SignetHeaderPath::MAX_ELECTRUM_POSITIONS * 128 {
            return Err(invalid());
        }
        let entries: Vec<Position> = serde_json::from_str(positions_json).map_err(|_| invalid())?;
        let positions = entries
            .into_iter()
            .map(|row| {
                let hash = BlockHash::from_str(&row.block_hash).map_err(|_| invalid())?;
                if hash.to_string() != row.block_hash {
                    return Err(invalid());
                }
                Ok((integer(&row.height)?, hash))
            })
            .collect::<Result<Vec<_>, _>>()?;
        self.path
            .add_electrum_positions(&positions)
            .map_err(|_| invalid())
    }

    pub fn add_electrum_block_time(
        &mut self,
        height: &str,
        block_hash: &str,
        parent_mtp: &str,
        block_mtp: &str,
    ) -> Result<(), JsValue> {
        let invalid = || JsValue::from_str("invalid Electrum spend time");
        let hash = BlockHash::from_str(block_hash).map_err(|_| invalid())?;
        if hash.to_string() != block_hash {
            return Err(invalid());
        }
        self.path
            .add_electrum_block_time(
                integer(height)?,
                hash,
                integer(parent_mtp)?,
                integer(block_mtp)?,
            )
            .map_err(|_| invalid())
    }

    pub fn fork(&self) -> BrowserSignetHeaderPath {
        Self {
            chain: self.chain,
            path: self.path.clone(),
        }
    }

    pub fn review_history(
        &self,
        funding_txid: &str,
        funding_vout: &str,
        request_json: &str,
        observed_at_utc: &str,
        now_utc: &str,
        max_age_seconds: &str,
    ) -> Result<crate::signet_history::BrowserSignetHistoryReview, JsValue> {
        crate::signet_history::BrowserSignetHistoryReview::new(
            self,
            funding_txid,
            funding_vout,
            request_json,
            observed_at_utc,
            now_utc,
            max_age_seconds,
        )
    }

    pub fn work_from(&self, height: &str) -> Result<String, JsValue> {
        let work = self
            .path
            .work_from(integer(height)?)
            .map_err(|_| JsValue::from_str("Signet work height outside verified path"))?;
        Ok(hex::encode(work.to_be_bytes()))
    }

    pub fn parent_mtp(&self, height: &str) -> Result<String, JsValue> {
        self.path
            .parent_mtp_at(integer(height)?)
            .map(|mtp| mtp.to_string())
            .map_err(|_| JsValue::from_str("Signet parent MTP height outside verified path"))
    }

    pub fn block_mtp(&self, height: &str) -> Result<String, JsValue> {
        self.path
            .median_time_past_at(integer(height)?)
            .map(|mtp| mtp.to_string())
            .map_err(|_| JsValue::from_str("Signet block MTP height outside verified path"))
    }

    pub fn verified_block_hash(&self, height: &str) -> Result<String, JsValue> {
        self.path
            .verified_block_hash(integer(height)?)
            .map(|hash| hash.to_string())
            .map_err(|_| JsValue::from_str("Signet block height outside verified path"))
    }

    pub fn start_script_scan(
        &self,
        script_pubkey: &str,
        start_height: &str,
        max_age_seconds: &str,
        observed_at_utc: Option<String>,
    ) -> Result<BrowserSignetScriptScan, JsValue> {
        BrowserSignetScriptScan::new(
            self.chain,
            self.path.clone(),
            script_pubkey,
            start_height,
            max_age_seconds,
            observed_at_utc.as_deref(),
        )
    }

    pub fn verify_input_isolation(
        &self,
        opposite: &BrowserSignetHeaderPath,
        now_utc: &str,
        request_json: &str,
    ) -> Result<String, JsValue> {
        if request_json.len() > 32_032_768 {
            return Err(JsValue::from_str("oversized Signet isolation request"));
        }
        let (root_height, proof) =
            verify_indexed_signet_isolation(&self.path, &opposite.path, now_utc, request_json)?;
        Ok(json!({
            "format": "purity-signet-input-isolation-v1",
            "network": self.path.network().as_str(),
            "intended_chain": self.chain.as_str(),
            "opposite_chain": opposite.chain.as_str(),
            "intended_tip": proof.intended_tip.to_string(),
            "opposite_tip": proof.opposite_tip.to_string(),
            "root_height": root_height.to_string(),
            "intended_root_block": proof.intended_root_block.to_string(),
            "opposite_root_block": proof.opposite_root_block.to_string(),
            "root_txid": proof.root_txid.to_string(),
            "opposite_coinbase_txid": proof.opposite_coinbase_txid.to_string(),
            "outpoint_txid": proof.outpoint.txid.to_string(),
            "outpoint_vout": proof.outpoint.vout.to_string(),
            "creation_height": proof.creation_height.to_string(),
            "creation_block": proof.creation_block.to_string(),
            "amount_sat": proof.output.value.to_sat().to_string(),
            "script_pubkey": hex::encode(proof.output.script_pubkey.as_bytes()),
            "utxo_status": "unknown",
            "mempool_status": "unknown",
            "funds_authorized": false,
        })
        .to_string())
    }

    pub fn review_input_isolation(
        &self,
        opposite: &BrowserSignetHeaderPath,
        observed_at_utc: &str,
        now_utc: &str,
        request_json: &str,
    ) -> Result<crate::signet_isolation::BrowserSignetInputIsolation, JsValue> {
        crate::signet_isolation::BrowserSignetInputIsolation::build(
            self,
            opposite,
            observed_at_utc,
            now_utc,
            request_json,
        )
    }

    pub fn tip(&self) -> String {
        json!({
            "network": self.path.network().as_str(),
            "chain": self.chain.as_str(),
            "checkpoint_height": self.path.network().checkpoint_height().to_string(),
            "height": self.path.tip_height().to_string(),
            "tip_hash": self.path.tip_hash().to_string(),
            "mtp": self.path.tip_mtp().to_string(),
            "segment_work": hex::encode(self.path.segment_work().to_be_bytes()),
        })
        .to_string()
    }
}

pub(super) fn bounded_output_total(transaction: &Transaction) -> Result<(), JsValue> {
    transaction.output.iter().try_fold(0_u64, |sum, output| {
        sum.checked_add(output.value.to_sat())
            .filter(|amount| *amount <= 2_100_000_000_000_000)
            .ok_or_else(|| JsValue::from_str("isolation transaction amount overflow"))
    })?;
    Ok(())
}

#[wasm_bindgen]
pub struct BrowserOutpointScan {
    scan: VerifiedOutpointScan,
    max_age: u64,
    funding_work: [u8; 32],
}

impl BrowserOutpointScan {
    pub(super) fn risk_snapshot(
        &self,
        now: u64,
    ) -> Result<(&VerifiedOutpointScan, [u8; 32], u64), JsValue> {
        let tip = &self.scan.scanned_through;
        if !tip.is_fresh(now, self.max_age) {
            return Err(JsValue::from_str("stale Electrum risk scan"));
        }
        let expires = tip
            .observed_at_utc
            .checked_add(self.max_age)
            .ok_or_else(|| JsValue::from_str("risk scan expiry overflow"))?;
        Ok((&self.scan, self.funding_work, expires))
    }
}

#[wasm_bindgen]
impl BrowserOutpointScan {
    pub fn from_electrum_unspent(
        profile: &str,
        evidence: &str,
        now: &str,
        age: &str,
        request: &str,
    ) -> Result<Self, JsValue> {
        let (scan, funding_work) =
            crate::electrum::verified_unspent_outpoint_scan(profile, evidence, now, age, request)?;
        Ok(Self {
            scan,
            max_age: integer(age)?,
            funding_work,
        })
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        let (proof, _, expires) = self.risk_snapshot(now)?;
        let tip = &proof.scanned_through;
        Ok(json!({
            "profile":tip.profile, "network":"regtest", "source":"electrum",
            "txid":proof.outpoint.txid.to_string(), "vout":proof.outpoint.vout.to_string(),
            "amount_sat":proof.output.value.to_sat().to_string(),
            "script_pubkey":hex::encode(proof.output.script_pubkey.as_bytes()),
            "is_coinbase":proof.is_coinbase, "creation_height":proof.creation.height.to_string(),
            "creation_block_hash":proof.creation.block_hash.to_string(),
            "confirmations":proof.creation.confirmations.to_string(),
            "tip_hash":tip.tip_hash, "tip_height":tip.height.to_string(),
            "tip_chainwork":tip.chainwork, "observed_at_utc":tip.observed_at_utc.to_string(),
            "checked_at_utc":now.to_string(), "expires_at_utc":expires.to_string(),
            "chain_status":"no_confirmed_spend",
            "spend":null, "mempool_status":"unknown", "funds_authorized":false
        })
        .to_string())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HeaderEvidence {
    headers: Vec<String>,
    observed_at_utc: String,
    #[serde(default)]
    electrum: Option<ElectrumPositions>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumPositions {
    tip: crate::electrum::RegtestElectrumTip,
    positions: Vec<ElectrumPosition>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumPosition {
    height: String,
    block_hash: BlockHash,
}

pub(super) fn bytes(raw: &str, max_bytes: usize) -> Result<Vec<u8>, JsValue> {
    if raw.len() > max_bytes * 2
        || !raw.len().is_multiple_of(2)
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(JsValue::from_str("invalid or oversized canonical hex"));
    }
    hex::decode(raw).map_err(|_| JsValue::from_str("invalid hex"))
}

pub(super) fn electrum_path(
    profile_json: &str,
    evidence_json: &str,
    now_utc: &str,
    max_age_seconds: &str,
) -> Result<(RegtestRuntimeProfile, RegtestHeaderPath), JsValue> {
    let profile = RegtestRuntimeProfile::parse(profile_json.as_bytes())
        .map_err(|_| JsValue::from_str("invalid local regtest profile"))?;
    let now = integer(now_utc)?;
    let max_age = integer(max_age_seconds)?;
    if max_age == 0 || evidence_json.len() > 2_000_000 {
        return Err(JsValue::from_str(
            "invalid observation policy or proof size",
        ));
    }
    let evidence: HeaderEvidence = serde_json::from_str(evidence_json)
        .map_err(|_| JsValue::from_str("invalid header evidence schema"))?;
    let observed_at_utc = integer(&evidence.observed_at_utc)?;
    let electrum = evidence
        .electrum
        .ok_or_else(|| JsValue::from_str("Electrum chain positions required"))?;
    let invalid = || JsValue::from_str("invalid Electrum chain positions");
    if !evidence.headers.is_empty() || !(1..=128).contains(&electrum.positions.len()) {
        return Err(invalid());
    }
    let mut positions = std::collections::BTreeMap::new();
    for position in electrum.positions {
        if positions
            .insert(integer(&position.height)?, position.block_hash)
            .is_some()
        {
            return Err(invalid());
        }
    }
    let tip = electrum
        .tip
        .local_observation(profile.id(), observed_at_utc)?;
    if !tip.is_fresh(now, max_age) {
        return Err(invalid());
    }
    let path = RegtestHeaderPath::from_electrum_positions(tip, positions, &profile)
        .map_err(|_| invalid())?;
    Ok((profile, path))
}

#[wasm_bindgen]
pub fn verify_browser_chain(
    profile_json: &str,
    evidence_json: &str,
    now_utc: &str,
    max_age_seconds: &str,
) -> Result<String, JsValue> {
    let (profile, path) = electrum_path(profile_json, evidence_json, now_utc, max_age_seconds)?;
    let tip = path.tip_observation();
    Ok(json!({
        "profile":profile.id(), "chain":profile.chain().as_str(), "network":"regtest",
        "source":"electrum", "tip_hash":tip.tip_hash,
        "height":tip.height.to_string(), "mtp":tip.mtp.to_string(),
        "block_time":tip.block_time.to_string(), "chainwork":tip.chainwork,
        "observed_at_utc":tip.observed_at_utc.to_string(), "funds_authorized":false
    })
    .to_string())
}
