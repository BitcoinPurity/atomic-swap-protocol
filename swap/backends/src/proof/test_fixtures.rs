//! Typed observations for testing runtime policies against modeled chain facts.

use super::{
    Error, FundingInputLocator, RegtestHeaderPath, RegtestIsolatedInput, TipObservation,
    VerifiedInclusion, VerifiedRegtestHtlcOutput,
};
use bitcoin::{block::Header, OutPoint, Transaction};

pub fn path(tip: TipObservation, headers: impl IntoIterator<Item = Header>) -> RegtestHeaderPath {
    RegtestHeaderPath {
        indexed_headers: headers
            .into_iter()
            .enumerate()
            .map(|(height, header)| (height as u64, header))
            .collect(),
        reported_positions: Default::default(),
        tip,
    }
}

pub fn isolated_input(
    own: &RegtestHeaderPath,
    opposite: &RegtestHeaderPath,
    root: &Transaction,
    height: u64,
    vout: u32,
) -> Result<RegtestIsolatedInput, Error> {
    let root_txid = root.compute_txid();
    let locator = FundingInputLocator {
        root_txid,
        root_height: height,
        root_vout: vout,
        outpoint: OutPoint::new(root_txid, vout),
        intended_root_block: own.block_hash_at(height).ok_or(Error::Chain)?,
        opposite_root_block: opposite.block_hash_at(height).ok_or(Error::Chain)?,
        steps: Vec::new(),
    };
    let output = root.output.get(vout as usize).ok_or(Error::Chain)?.clone();
    RegtestIsolatedInput::from_indexed(&locator, output, own, opposite)
}

pub fn confirmed_htlc(
    path: &RegtestHeaderPath,
    transaction: &Transaction,
    height: u64,
    vout: u32,
    now: u64,
    max_age: u64,
) -> Result<VerifiedRegtestHtlcOutput, Error> {
    let tip = path.tip_observation();
    let txid = transaction.compute_txid();
    let point = OutPoint::new(txid, vout);
    let output = transaction.output.get(vout as usize).ok_or(Error::Chain)?;
    let inclusion = VerifiedInclusion {
        block_hash: path.block_hash_at(height).ok_or(Error::Chain)?,
        height,
        txid,
        profile: tip.profile.clone(),
        tip_hash: path.block_hash_at(tip.height).ok_or(Error::Chain)?,
        tip_height: tip.height,
        tip_chainwork: tip.chainwork.clone(),
        confirmations: tip.height.checked_sub(height).ok_or(Error::Chain)? + 1,
    };
    VerifiedRegtestHtlcOutput::from_electrum(
        point,
        transaction.compute_wtxid(),
        output,
        inclusion,
        tip,
        now,
        max_age,
    )
}
