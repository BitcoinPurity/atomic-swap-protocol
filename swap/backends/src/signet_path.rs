mod isolation;
pub use isolation::{
    SignetIndexedIsolationRequest, SignetInputIsolation, MAX_SIGNET_ANCESTRY_SPENDS,
};

use super::{ChainKind, Error, TipTransition};
use bitcoin::{
    block::Header,
    consensus::deserialize,
    hashes::Hash,
    pow::{Target, Work},
    BlockHash,
};
use num_bigint::BigUint;
use serde::Deserialize;
use std::collections::{BTreeMap, VecDeque};
use std::str::FromStr;
use std::sync::Arc;

const PURITY_FORK: u64 = 327_022;
const BITCOIN_FIRST_HASH: &str = "00000007deafc2100a30b01024a48470df1a73bd5c957df746cc173d7ee9dc2a";
const PURITY_FORK_HASH: &str = "00000004b42cf68f94be9dd89b65e44cae31eee382137221b83b5b261d3e3c20";
const MEDIAN_WINDOW: usize = 11;

#[derive(Deserialize)]
struct Checkpoint {
    recent_header_hex: Vec<String>,
}

#[derive(Clone)]
struct ElectrumSignetWindow {
    headers: Arc<[Header]>,
    positions: Arc<BTreeMap<u64, BlockHash>>,
    block_times: Arc<BTreeMap<u64, (u64, u64)>>,
}

/// Retains chain positions and times reported by the selected Signet Electrum service.
#[derive(Clone)]
pub struct SignetHeaderPath {
    chain: ChainKind,
    recent: VecDeque<Header>,
    height: u64,
    segment_work: Work,
    max_header_time: u32,
    verified: Arc<Vec<(BlockHash, Work, u64)>>,
    electrum_window: Option<ElectrumSignetWindow>,
}

impl SignetHeaderPath {
    pub const CHECKPOINT_HEIGHT: u64 = PURITY_FORK - 1;
    pub const MAX_ELECTRUM_HEADERS: usize = 20_000;
    pub const MAX_ELECTRUM_POSITIONS: usize = 1024;

    pub fn activation_block_hash(chain: ChainKind) -> &'static str {
        match chain {
            ChainKind::Bitcoin => BITCOIN_FIRST_HASH,
            ChainKind::Purity => PURITY_FORK_HASH,
        }
    }

    /// Imports position and time data from an explicitly trusted Electrum index.
    pub fn from_electrum_headers(chain: ChainKind, encoded: &[u8]) -> Result<Self, Error> {
        if encoded.is_empty()
            || !encoded.len().is_multiple_of(80)
            || encoded.len() / 80 > Self::MAX_ELECTRUM_HEADERS
        {
            return Err(Error::Response);
        }
        let checkpoint: Checkpoint = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-header-checkpoint.json"
        ))
        .map_err(|_| Error::Config)?;
        let recent: VecDeque<_> = checkpoint
            .recent_header_hex
            .iter()
            .map(|raw| decode_header(raw))
            .collect::<Result<_, _>>()?;
        if recent.len() != MEDIAN_WINDOW {
            return Err(Error::Config);
        }
        let mut path = Self {
            chain,
            max_header_time: recent
                .iter()
                .map(|header| header.time)
                .max()
                .ok_or(Error::Config)?,
            recent,
            height: Self::CHECKPOINT_HEIGHT,
            segment_work: Work::from_be_bytes([0; 32]),
            verified: Arc::default(),
            electrum_window: None,
        };
        let mut positions = Vec::with_capacity(encoded.len() / 80);
        for bytes in encoded.chunks_exact(80) {
            let header: Header = deserialize(bytes).map_err(|_| Error::Response)?;
            let hash = header.block_hash();
            if (path.height == Self::CHECKPOINT_HEIGHT
                && hash.to_string() != Self::activation_block_hash(chain))
                || header.target() == Target::ZERO
            {
                return Err(Error::Chain);
            }
            let work = header.work();
            if path.segment_work > Work::from_be_bytes([255; 32]) - work {
                return Err(Error::Chain);
            }
            path.segment_work = path.segment_work + work;
            positions.push((hash, path.segment_work, path.tip_mtp()));
            path.max_header_time = path.max_header_time.max(header.time);
            path.height += 1;
            path.recent.pop_front();
            path.recent.push_back(header);
        }
        path.verified = Arc::new(positions);
        Ok(path)
    }

    pub fn from_electrum_window(
        chain: ChainKind,
        height: u64,
        encoded: &[u8],
    ) -> Result<Self, Error> {
        let count = MEDIAN_WINDOW + 1;
        if !(PURITY_FORK..=u64::from(u32::MAX)).contains(&height)
            || encoded.len() != count * Header::SIZE
        {
            return Err(Error::Response);
        }
        let window: Vec<Header> = encoded
            .chunks_exact(Header::SIZE)
            .map(|raw| deserialize(raw).map_err(|_| Error::Response))
            .collect::<Result<_, _>>()?;
        if let Some(activation) = usize::try_from(height - PURITY_FORK)
            .ok()
            .and_then(|offset| MEDIAN_WINDOW.checked_sub(offset))
            .map(|index| window[index])
        {
            if activation.block_hash().to_string() != Self::activation_block_hash(chain) {
                return Err(Error::Chain);
            }
        }
        Ok(Self {
            chain,
            recent: window[1..].iter().copied().collect(),
            height,
            segment_work: signet_work_floor(height - Self::CHECKPOINT_HEIGHT),
            max_header_time: window.iter().map(|header| header.time).max().unwrap(),
            verified: Arc::default(),
            electrum_window: Some(ElectrumSignetWindow {
                headers: window.into(),
                positions: Arc::default(),
                block_times: Arc::default(),
            }),
        })
    }

    /// Retains positions reported by the selected index at this path's pinned tip.
    pub fn add_electrum_positions(&mut self, positions: &[(u64, BlockHash)]) -> Result<(), Error> {
        let window = self.electrum_window.as_ref().ok_or(Error::Chain)?;
        if positions.len() > Self::MAX_ELECTRUM_POSITIONS
            || !positions.windows(2).all(|pair| pair[0].0 < pair[1].0)
        {
            return Err(Error::Response);
        }
        let mut next = window.positions.as_ref().clone();
        for &(height, hash) in positions {
            if !(PURITY_FORK..=self.height).contains(&height) || hash == BlockHash::all_zeros() {
                return Err(Error::Response);
            }
            if let Ok(known) = self.verified_block_hash(height) {
                if known != hash {
                    return Err(Error::Chain);
                }
            } else {
                next.insert(height, hash);
            }
        }
        if next.len() > Self::MAX_ELECTRUM_POSITIONS {
            return Err(Error::Response);
        }
        self.electrum_window.as_mut().ok_or(Error::Chain)?.positions = Arc::new(next);
        Ok(())
    }

    pub fn add_electrum_block_time(
        &mut self,
        height: u64,
        hash: BlockHash,
        parent_mtp: u64,
        block_mtp: u64,
    ) -> Result<(), Error> {
        if self.electrum_window.is_none()
            || self.verified_block_hash(height)? != hash
            || parent_mtp == 0
            || parent_mtp > block_mtp
            || block_mtp > self.tip_mtp()
            || self
                .parent_mtp_at(height)
                .is_ok_and(|known| known != parent_mtp)
            || self
                .median_time_past_at(height)
                .is_ok_and(|known| known != block_mtp)
        {
            return Err(Error::Chain);
        }
        let times = Arc::make_mut(
            &mut self
                .electrum_window
                .as_mut()
                .ok_or(Error::Chain)?
                .block_times,
        );
        if times.len() == Self::MAX_ELECTRUM_POSITIONS && !times.contains_key(&height) {
            return Err(Error::Response);
        }
        times.insert(height, (parent_mtp, block_mtp));
        Ok(())
    }

    pub fn verified_block_hash(&self, height: u64) -> Result<BlockHash, Error> {
        if let Some(window) = &self.electrum_window {
            if height == PURITY_FORK {
                return BlockHash::from_str(Self::activation_block_hash(self.chain))
                    .map_err(|_| Error::Chain);
            }
            if !(PURITY_FORK..=self.height).contains(&height) {
                return Err(Error::Chain);
            }
            if self.height - height <= MEDIAN_WINDOW as u64 {
                return Ok(
                    window.headers[MEDIAN_WINDOW - (self.height - height) as usize].block_hash(),
                );
            }
            return window.positions.get(&height).copied().ok_or(Error::Chain);
        }
        let index = height
            .checked_sub(PURITY_FORK)
            .and_then(|offset| usize::try_from(offset).ok())
            .ok_or(Error::Chain)?;
        let (hash, _, _) = self.verified.get(index).ok_or(Error::Chain)?;
        Ok(*hash)
    }

    pub fn parent_mtp_at(&self, height: u64) -> Result<u64, Error> {
        if let Some(window) = &self.electrum_window {
            if height != self.height {
                return window
                    .block_times
                    .get(&height)
                    .map(|times| times.0)
                    .ok_or(Error::Chain);
            }
            let mut times: [u32; MEDIAN_WINDOW] = std::array::from_fn(|i| window.headers[i].time);
            times.sort_unstable();
            return Ok(u64::from(times[MEDIAN_WINDOW / 2]));
        }
        let index = height
            .checked_sub(PURITY_FORK)
            .and_then(|offset| usize::try_from(offset).ok())
            .ok_or(Error::Chain)?;
        self.verified
            .get(index)
            .map(|entry| entry.2)
            .ok_or(Error::Chain)
    }

    pub fn median_time_past_at(&self, height: u64) -> Result<u64, Error> {
        self.verified_block_hash(height)?;
        if height == self.tip_height() {
            Ok(self.tip_mtp())
        } else if let Some(times) = self
            .electrum_window
            .as_ref()
            .and_then(|window| window.block_times.get(&height))
        {
            Ok(times.1)
        } else {
            self.parent_mtp_at(height.checked_add(1).ok_or(Error::Chain)?)
        }
    }

    pub fn check_header_clock(&self, observed_at_utc: u64) -> Result<(), Error> {
        if u64::from(self.max_header_time) > observed_at_utc.saturating_add(7200) {
            return Err(Error::Chain);
        }
        Ok(())
    }

    pub fn transition_to(&self, next: &Self) -> Result<TipTransition, Error> {
        if self.chain != next.chain {
            return Err(Error::Chain);
        }
        if self.electrum_window.is_some() || next.electrum_window.is_some() {
            if next.height >= self.height
                && next.verified_block_hash(self.height).ok() == Some(self.tip_hash())
            {
                return Ok(if next.height == self.height {
                    TipTransition::Unchanged
                } else {
                    TipTransition::Extended {
                        added: next.height - self.height,
                    }
                });
            }
            let common = [self, next]
                .into_iter()
                .filter_map(|path| path.electrum_window.as_ref().map(|window| (path, window)))
                .flat_map(|(path, window)| {
                    (path
                        .height
                        .saturating_sub(MEDIAN_WINDOW as u64)
                        .max(PURITY_FORK)..=path.height)
                        .chain(window.positions.keys().copied())
                })
                .filter(|&height| {
                    self.verified_block_hash(height)
                        .ok()
                        .is_some_and(|hash| next.verified_block_hash(height).ok() == Some(hash))
                })
                .max()
                .unwrap_or(PURITY_FORK);
            return Ok(TipTransition::Reorganized {
                fork_height: common,
                removed: self.height.saturating_sub(common),
                added: next.height.saturating_sub(common),
            });
        }
        let common = self
            .verified
            .iter()
            .zip(next.verified.iter())
            .take_while(|(old, new)| old.0 == new.0)
            .count();
        if common == self.verified.len() && common == next.verified.len() {
            Ok(TipTransition::Unchanged)
        } else if common == self.verified.len() {
            Ok(TipTransition::Extended {
                added: (next.verified.len() - common) as u64,
            })
        } else {
            Ok(TipTransition::Reorganized {
                fork_height: Self::CHECKPOINT_HEIGHT + common as u64,
                removed: (self.verified.len() - common) as u64,
                added: (next.verified.len() - common) as u64,
            })
        }
    }

    fn tip(&self) -> Header {
        self.recent[MEDIAN_WINDOW - 1]
    }

    pub fn tip_height(&self) -> u64 {
        self.height
    }

    pub fn tip_hash(&self) -> BlockHash {
        self.tip().block_hash()
    }

    pub fn tip_mtp(&self) -> u64 {
        let mut times: [u32; MEDIAN_WINDOW] = std::array::from_fn(|i| self.recent[i].time);
        times.sort_unstable();
        u64::from(times[MEDIAN_WINDOW / 2])
    }

    pub fn segment_work(&self) -> Work {
        self.segment_work
    }

    /// Work from the reported block position through the tip, inclusive.
    pub fn work_from(&self, height: u64) -> Result<Work, Error> {
        if self.electrum_window.is_some() {
            self.verified_block_hash(height)?;
            return Ok(signet_work_floor(self.height - height + 1));
        }
        let index = height
            .checked_sub(PURITY_FORK)
            .and_then(|offset| usize::try_from(offset).ok())
            .filter(|&index| index < self.verified.len())
            .ok_or(Error::Chain)?;
        let before = if index == 0 {
            Work::from_be_bytes([0; 32])
        } else {
            self.verified[index - 1].1
        };
        Ok(self.segment_work - before)
    }
}

fn signet_work_floor(blocks: u64) -> Work {
    // The maximum permitted target gives a lower bound without the historical headers.
    let minimum = BigUint::from_bytes_be(&Target::MAX_ATTAINABLE_SIGNET.to_work().to_be_bytes());
    let bytes = (minimum * blocks).to_bytes_be();
    let mut work = [0; 32];
    work[32 - bytes.len()..].copy_from_slice(&bytes);
    Work::from_be_bytes(work)
}

fn decode_header(raw: &str) -> Result<Header, Error> {
    let bytes = hex::decode(raw).map_err(|_| Error::Config)?;
    deserialize(&bytes).map_err(|_| Error::Config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::hashes::Hash;
    use serde_json::Value;

    #[test]
    fn electrum_tip_window_pins_the_activation_and_uses_each_original_parent_median() {
        let checkpoint: Checkpoint = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-header-checkpoint.json"
        ))
        .unwrap();
        let activation: Value = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-activation-coinbases.json"
        ))
        .unwrap();
        let successors: Value = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-header-successors.json"
        ))
        .unwrap();
        for (chain, other) in [
            (ChainKind::Bitcoin, ChainKind::Purity),
            (ChainKind::Purity, ChainKind::Bitcoin),
        ] {
            let name = chain.as_str();
            let mut headers = checkpoint.recent_header_hex.clone();
            let mut paths = Vec::new();
            for (index, row) in std::iter::once(&activation[name])
                .chain(successors[name]["successors"].as_array().unwrap())
                .enumerate()
            {
                let mut times: Vec<_> = headers[headers.len() - 11..]
                    .iter()
                    .map(|raw| decode_header(raw).unwrap().time)
                    .collect();
                times.sort_unstable();
                headers.push(row["header_hex"].as_str().unwrap().into());
                let raw = hex::decode(headers[headers.len() - 12..].concat()).unwrap();
                let height = PURITY_FORK + index as u64;
                let path = SignetHeaderPath::from_electrum_window(chain, height, &raw).unwrap();
                assert!(SignetHeaderPath::from_electrum_window(other, height, &raw).is_err());
                assert_eq!(path.tip_hash().to_string(), row["block_hash"]);
                assert_eq!(path.parent_mtp_at(height).unwrap(), u64::from(times[5]));
                assert!(path.parent_mtp_at(height + 1).is_err());
                paths.push(path);
            }
            assert_eq!(
                paths[0].transition_to(&paths[2]).unwrap(),
                TipTransition::Extended { added: 2 }
            );
            assert_eq!(
                paths[2].transition_to(&paths[0]).unwrap(),
                TipTransition::Reorganized {
                    fork_height: PURITY_FORK,
                    removed: 2,
                    added: 0,
                }
            );
        }
    }

    #[test]
    fn electrum_import_uses_reported_positions_without_validating_header_linkage() {
        let activation: Value = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-activation-coinbases.json"
        ))
        .unwrap();
        let first = decode_header(activation["bitcoin"]["header_hex"].as_str().unwrap()).unwrap();
        let next = Header {
            prev_blockhash: BlockHash::all_zeros(),
            nonce: first.nonce.wrapping_add(1),
            ..first
        };
        let encoded = [
            bitcoin::consensus::serialize(&first),
            bitcoin::consensus::serialize(&next),
        ]
        .concat();
        let path = SignetHeaderPath::from_electrum_headers(ChainKind::Bitcoin, &encoded).unwrap();
        assert_eq!(path.tip_hash(), next.block_hash());
        assert_eq!(path.tip_height(), SignetHeaderPath::CHECKPOINT_HEIGHT + 2);
        assert_eq!(path.work_from(path.tip_height()).unwrap(), next.work());
    }
}

#[cfg(test)]
mod isolation_tests;
