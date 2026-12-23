use super::{Error, TipObservation, UtxoAvailability, UtxoObservation};
use bitcoin::{
    block::Header, pow::Work, BlockHash, OutPoint, Sequence, Transaction, TxOut, Txid, Wtxid,
};
use std::collections::{BTreeMap, HashSet};

#[cfg(feature = "test-fixtures")]
pub mod test_fixtures;

#[derive(Debug, Clone)]
pub struct RegtestHeaderPath {
    indexed_headers: BTreeMap<u64, Header>,
    reported_positions: BTreeMap<u64, BlockHash>,
    tip: TipObservation,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedOutpointScan {
    pub outpoint: OutPoint,
    pub output: TxOut,
    pub creation: VerifiedInclusion,
    pub is_coinbase: bool,
    pub spend: Option<VerifiedInclusion>,
    pub scanned_through: TipObservation,
}

pub struct FundingInputPolicy<'a> {
    pub intended_path: &'a RegtestHeaderPath,
    pub opposite_path: &'a RegtestHeaderPath,
    pub min_root_height: u64,
    pub min_root_depth: u64,
    pub now_utc: u64,
    pub max_age_seconds: u64,
}

pub struct CheckedFundingInputs {
    prevouts: Vec<TxOut>,
    profile: String,
    opposite_profile: String,
    recovery_locators: Vec<FundingInputLocator>,
    funding_txid: Txid,
    intended_tip: BlockHash,
    opposite_tip: BlockHash,
    verified_root_depth: u64,
    checked_at_utc: u64,
    expires_at_utc: u64,
}

pub struct VerifiedRegtestHtlcOutput {
    outpoint: OutPoint,
    funding_wtxid: Wtxid,
    output: TxOut,
    inclusion: VerifiedInclusion,
    checked_at_utc: u64,
    expires_at_utc: u64,
}

impl VerifiedRegtestHtlcOutput {
    #[cfg(feature = "native")]
    pub(crate) fn from_electrum(
        outpoint: OutPoint,
        funding_wtxid: Wtxid,
        output: &TxOut,
        inclusion: VerifiedInclusion,
        tip: &TipObservation,
        now_utc: u64,
        max_age_seconds: u64,
    ) -> Result<Self, Error> {
        if !tip.is_fresh(now_utc, max_age_seconds) {
            return Err(Error::Chain);
        }
        Ok(Self {
            outpoint,
            funding_wtxid,
            output: output.clone(),
            inclusion,
            checked_at_utc: now_utc,
            expires_at_utc: tip
                .observed_at_utc
                .checked_add(max_age_seconds)
                .ok_or(Error::Chain)?,
        })
    }

    pub fn checked_at_utc(&self) -> u64 {
        self.checked_at_utc
    }

    pub fn outpoint(&self) -> OutPoint {
        self.outpoint
    }

    pub fn funding_wtxid(&self) -> Wtxid {
        self.funding_wtxid
    }

    pub fn output(&self) -> &TxOut {
        &self.output
    }

    pub fn inclusion(&self) -> &VerifiedInclusion {
        &self.inclusion
    }

    pub fn is_fresh(&self, now_utc: u64) -> bool {
        now_utc >= self.checked_at_utc && now_utc <= self.expires_at_utc
    }
}

impl CheckedFundingInputs {
    pub fn prevouts(&self) -> &[TxOut] {
        &self.prevouts
    }
    pub fn profile(&self) -> &str {
        &self.profile
    }
    pub fn opposite_profile(&self) -> &str {
        &self.opposite_profile
    }
    pub fn recovery_locators(&self) -> &[FundingInputLocator] {
        &self.recovery_locators
    }
    pub fn funding_txid(&self) -> Txid {
        self.funding_txid
    }
    pub fn intended_tip(&self) -> BlockHash {
        self.intended_tip
    }
    pub fn opposite_tip(&self) -> BlockHash {
        self.opposite_tip
    }
    pub fn verified_root_depth(&self) -> u64 {
        self.verified_root_depth
    }
    pub fn checked_at_utc(&self) -> u64 {
        self.checked_at_utc
    }
    pub fn is_fresh(&self, now_utc: u64) -> bool {
        now_utc >= self.checked_at_utc && now_utc <= self.expires_at_utc
    }
}

/// Binds each unsigned funding input to an authenticated regtest ancestry path and
/// a same-tip positive UTXO observation. Local wallet ownership remains separate.
pub fn check_regtest_funding_inputs(
    funding: &Transaction,
    observations: &[UtxoObservation],
    ancestry: &[RegtestIsolatedInput],
    policy: &FundingInputPolicy<'_>,
) -> Result<CheckedFundingInputs, Error> {
    let intended = policy.intended_path.tip_observation();
    let opposite = policy.opposite_path.tip_observation();
    if funding.input.is_empty()
        || funding.input.len() != observations.len()
        || funding.input.len() != ancestry.len()
        || intended.profile == opposite.profile
        || policy.min_root_depth == 0
        || policy.max_age_seconds == 0
        || !intended.is_fresh(policy.now_utc, policy.max_age_seconds)
        || !opposite.is_fresh(policy.now_utc, policy.max_age_seconds)
    {
        return Err(Error::Chain);
    }
    let intended_tip = policy
        .intended_path
        .block_hash_at(intended.height)
        .ok_or(Error::Chain)?;
    let opposite_tip = policy
        .opposite_path
        .block_hash_at(opposite.height)
        .ok_or(Error::Chain)?;
    let mut seen = HashSet::new();
    let mut prevouts = Vec::with_capacity(funding.input.len());
    let mut verified_root_depth = u64::MAX;
    let mut expires_at_utc = intended
        .observed_at_utc
        .min(opposite.observed_at_utc)
        .checked_add(policy.max_age_seconds)
        .ok_or(Error::Chain)?;
    for ((input, observation), proof) in funding.input.iter().zip(observations).zip(ancestry) {
        let tip = &observation.tip;
        if !seen.insert(input.previous_output)
            || !input.script_sig.is_empty()
            || !input.witness.is_empty()
            || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || input.previous_output != observation.outpoint
            || input.previous_output != proof.outpoint
            || observation.availability != UtxoAvailability::Unspent
            || !observation.script_pubkey.is_p2wpkh()
            || observation.amount_sat != proof.output.value.to_sat()
            || observation.script_pubkey != proof.output.script_pubkey
            || tip.profile != intended.profile
            || tip.tip_hash != intended.tip_hash
            || tip.height != intended.height
            || tip.chainwork != intended.chainwork
            || tip.mtp != intended.mtp
            || !tip.is_fresh(policy.now_utc, policy.max_age_seconds)
            || proof.intended_profile != intended.profile
            || proof.opposite_profile != opposite.profile
            || proof.intended_tip != intended_tip
            || proof.opposite_tip != opposite_tip
            || proof.intended_tip_height != intended.height
            || proof.opposite_tip_height != opposite.height
            || proof.root_height <= policy.min_root_height
            || intended.height < proof.root_height
            || opposite.height < proof.root_height
            || intended.height - proof.root_height + 1 < policy.min_root_depth
            || opposite.height - proof.root_height + 1 < policy.min_root_depth
        {
            return Err(Error::Chain);
        }
        expires_at_utc = expires_at_utc.min(
            tip.observed_at_utc
                .checked_add(policy.max_age_seconds)
                .ok_or(Error::Chain)?,
        );
        verified_root_depth = verified_root_depth.min(
            (intended.height - proof.root_height + 1).min(opposite.height - proof.root_height + 1),
        );
        prevouts.push(proof.output.clone());
    }
    Ok(CheckedFundingInputs {
        prevouts,
        profile: intended.profile.clone(),
        opposite_profile: opposite.profile.clone(),
        recovery_locators: ancestry
            .iter()
            .map(|proof| proof.recovery_locator.clone())
            .collect(),
        funding_txid: funding.compute_txid(),
        intended_tip,
        opposite_tip,
        verified_root_depth,
        checked_at_utc: policy.now_utc,
        expires_at_utc,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TipTransition {
    Unchanged,
    Extended {
        added: u64,
    },
    Reorganized {
        fork_height: u64,
        removed: u64,
        added: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedInclusion {
    pub block_hash: BlockHash,
    pub height: u64,
    pub txid: Txid,
    pub profile: String,
    pub tip_hash: BlockHash,
    pub tip_height: u64,
    pub tip_chainwork: String,
    pub confirmations: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FundingAncestorLocator {
    pub txid: Txid,
    pub block_hash: BlockHash,
    pub height: u64,
    pub next_output_vout: u32,
}

/// Query hints copied only after ancestry validation. These locations are
/// not fresh chain evidence and must be revalidated before a funding send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FundingInputLocator {
    pub outpoint: OutPoint,
    pub root_txid: Txid,
    pub root_height: u64,
    pub root_vout: u32,
    pub intended_root_block: BlockHash,
    pub opposite_root_block: BlockHash,
    pub steps: Vec<FundingAncestorLocator>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegtestIsolatedInput {
    outpoint: OutPoint,
    output: TxOut,
    intended_profile: String,
    opposite_profile: String,
    root_txid: Txid,
    root_height: u64,
    intended_root_block: BlockHash,
    opposite_root_block: BlockHash,
    intended_tip: BlockHash,
    opposite_tip: BlockHash,
    intended_tip_height: u64,
    opposite_tip_height: u64,
    recovery_locator: FundingInputLocator,
}

impl RegtestIsolatedInput {
    #[cfg(feature = "native")]
    pub(super) fn from_indexed(
        locator: &FundingInputLocator,
        output: TxOut,
        own: &RegtestHeaderPath,
        other: &RegtestHeaderPath,
    ) -> Result<Self, Error> {
        Ok(Self {
            outpoint: locator.outpoint,
            output,
            intended_profile: own.tip.profile.clone(),
            opposite_profile: other.tip.profile.clone(),
            root_txid: locator.root_txid,
            root_height: locator.root_height,
            intended_root_block: locator.intended_root_block,
            opposite_root_block: locator.opposite_root_block,
            intended_tip: own.block_hash_at(own.tip.height).ok_or(Error::Chain)?,
            opposite_tip: other.block_hash_at(other.tip.height).ok_or(Error::Chain)?,
            intended_tip_height: own.tip.height,
            opposite_tip_height: other.tip.height,
            recovery_locator: locator.clone(),
        })
    }

    pub fn recovery_locator(&self) -> &FundingInputLocator {
        &self.recovery_locator
    }
    pub fn outpoint(&self) -> OutPoint {
        self.outpoint
    }
    pub fn output(&self) -> &TxOut {
        &self.output
    }
    pub fn intended_profile(&self) -> &str {
        &self.intended_profile
    }
    pub fn opposite_profile(&self) -> &str {
        &self.opposite_profile
    }
    pub fn root_txid(&self) -> Txid {
        self.root_txid
    }
    pub fn root_height(&self) -> u64 {
        self.root_height
    }
    pub fn intended_root_block(&self) -> BlockHash {
        self.intended_root_block
    }
    pub fn opposite_root_block(&self) -> BlockHash {
        self.opposite_root_block
    }
    pub fn intended_tip(&self) -> BlockHash {
        self.intended_tip
    }
    pub fn opposite_tip(&self) -> BlockHash {
        self.opposite_tip
    }
    pub fn intended_tip_height(&self) -> u64 {
        self.intended_tip_height
    }
    pub fn opposite_tip_height(&self) -> u64 {
        self.opposite_tip_height
    }
}

fn indexed_mtp(headers: &BTreeMap<u64, Header>, height: u64) -> Option<u64> {
    let mut times = (height.saturating_sub(10)..=height)
        .map(|at| headers.get(&at).map(|header| header.time))
        .collect::<Option<Vec<_>>>()?;
    times.sort_unstable();
    Some(u64::from(times[times.len() / 2]))
}

fn indexed_regtest_work(block_count: u64) -> Work {
    // Both regtest profiles have fixed nBits 0x207fffff, with two units of work per block.
    let mut bytes = [0; 32];
    bytes[24..].copy_from_slice(&(block_count * 2).to_be_bytes());
    Work::from_be_bytes(bytes)
}

impl RegtestHeaderPath {
    /// Binds sparse positions reported by a trusted regtest Electrum gateway.
    pub fn from_electrum_positions(
        tip: TipObservation,
        positions: BTreeMap<u64, BlockHash>,
        profile: &super::RegtestRuntimeProfile,
    ) -> Result<Self, Error> {
        if tip.source != super::ObservationSource::Electrum
            || tip.profile != profile.id()
            || tip.height > u64::from(u32::MAX)
            || positions.keys().any(|height| *height > tip.height)
            || positions
                .get(&tip.height)
                .is_none_or(|hash| hash.to_string() != tip.tip_hash)
            || positions
                .get(&profile.anchor_height())
                .is_none_or(|hash| hash.to_string() != profile.anchor_hash())
            || tip.chainwork != hex::encode(indexed_regtest_work(tip.height + 1).to_be_bytes())
        {
            return Err(Error::Chain);
        }
        Ok(Self {
            indexed_headers: BTreeMap::new(),
            reported_positions: positions,
            tip,
        })
    }

    #[cfg(feature = "native")]
    pub(crate) fn from_electrum(
        height: u64,
        header: Header,
        indexed_headers: BTreeMap<u64, Header>,
        profile: &super::RegtestRuntimeProfile,
        observed_at_utc: u64,
    ) -> Result<Self, Error> {
        if indexed_headers.get(&height) != Some(&header)
            || indexed_headers
                .get(&profile.anchor_height())
                .is_none_or(|anchor| anchor.block_hash().to_string() != profile.anchor_hash())
        {
            return Err(Error::Chain);
        }
        let mtp = indexed_mtp(&indexed_headers, height).ok_or(Error::Response)?;
        let tip = TipObservation {
            profile: profile.id().into(),
            tip_hash: header.block_hash().to_string(),
            height,
            mtp,
            block_time: u64::from(header.time),
            chainwork: hex::encode(indexed_regtest_work(height + 1).to_be_bytes()),
            observed_at_utc,
            source: super::ObservationSource::Electrum,
        };
        Ok(Self {
            indexed_headers,
            reported_positions: BTreeMap::new(),
            tip,
        })
    }

    #[cfg(feature = "native")]
    pub(crate) fn indexed_headers(&self) -> &BTreeMap<u64, Header> {
        &self.indexed_headers
    }

    #[cfg(feature = "native")]
    pub(crate) fn retain_indexed_header(
        &mut self,
        height: u64,
        header: Header,
    ) -> Result<(), Error> {
        if height > self.tip.height
            || self
                .indexed_headers
                .insert(height, header)
                .is_some_and(|old| old != header)
        {
            return Err(Error::Chain);
        }
        Ok(())
    }

    pub fn median_time_past_at(&self, height: u64) -> Option<u64> {
        indexed_mtp(&self.indexed_headers, height)
    }

    pub fn block_hash_at(&self, height: u64) -> Option<BlockHash> {
        self.indexed_headers
            .get(&height)
            .map(Header::block_hash)
            .or_else(|| self.reported_positions.get(&height).copied())
    }

    pub fn height_of_block(&self, hash: BlockHash) -> Option<u64> {
        self.indexed_headers
            .iter()
            .find_map(|(&height, header)| (header.block_hash() == hash).then_some(height))
            .or_else(|| {
                self.reported_positions
                    .iter()
                    .find_map(|(&height, seen)| (*seen == hash).then_some(height))
            })
    }

    /// Regtest work from a reported inclusion position through this tip.
    pub fn accumulated_work_from(&self, height: u64) -> Option<Work> {
        self.block_hash_at(height)
            .is_some()
            .then(|| indexed_regtest_work(self.tip.height - height + 1))
    }

    pub fn tip_observation(&self) -> &TipObservation {
        &self.tip
    }

    pub fn transition_to(&self, next: &Self) -> Result<TipTransition, Error> {
        if self.tip.profile != next.tip.profile
            || self.tip.source != next.tip.source
            || next.tip.height < self.tip.height
            || self.block_hash_at(self.tip.height) != next.block_hash_at(self.tip.height)
        {
            return Err(Error::Chain);
        }
        Ok(if self.tip.height == next.tip.height {
            TipTransition::Unchanged
        } else {
            TipTransition::Extended {
                added: next.tip.height - self.tip.height,
            }
        })
    }
}
