use super::{decode_header, Error, SignetHeaderPath, SignetPosition, MEDIAN_WINDOW};
use crate::ChainKind;
use bitcoin::{
    block::Header,
    consensus::{deserialize, params, serialize},
    hashes::{sha256d, Hash},
    pow::{CompactTarget, Target, Work},
    Transaction, TxMerkleNode,
};
use num_bigint::BigUint;
use serde::Deserialize;
use std::sync::Arc;

const RETARGET_BLOCKS: u64 = 2016;
const ASERT_ANCHOR: u64 = 961_632;
const ASERT_HALF_LIFE: i64 = 86_400;
const BLOCK_SPACING: i64 = 600;
const MAX_MERKLE_DEPTH: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublicNetwork {
    Signet,
    Mainnet,
}

impl PublicNetwork {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Signet => "signet",
            Self::Mainnet => "mainnet",
        }
    }

    pub const fn activation_height(self) -> u64 {
        match self {
            Self::Signet => 327_022,
            Self::Mainnet => 961_637,
        }
    }

    pub const fn checkpoint_height(self) -> u64 {
        self.activation_height() - 1
    }

    pub fn activation_block_hash(self, chain: ChainKind) -> &'static str {
        match (self, chain) {
            (Self::Signet, ChainKind::Bitcoin) => {
                "00000007deafc2100a30b01024a48470df1a73bd5c957df746cc173d7ee9dc2a"
            }
            (Self::Signet, ChainKind::Purity) => {
                "00000004b42cf68f94be9dd89b65e44cae31eee382137221b83b5b261d3e3c20"
            }
            (Self::Mainnet, ChainKind::Bitcoin) => {
                "00000000000000000002188327f2e64d8fceede5b727e8bb6e7bd21617ca12bb"
            }
            (Self::Mainnet, ChainKind::Purity) => {
                "0000000000000000003ea74f4dafdda7ed4e02c4c1ccb9768e0ca4f9e1a35159"
            }
        }
    }
}

#[derive(Deserialize)]
struct Checkpoint {
    recent_header_hex: ChainHeaders,
}

#[derive(Deserialize)]
struct ChainHeaders {
    bitcoin: Vec<String>,
    purity: Vec<String>,
}

/// Chain-specific inputs of the next required target.
#[derive(Clone, Copy)]
pub(super) enum Difficulty {
    Retarget { period_start: u32 },
    Asert { anchor: CompactTarget, time: u32 },
}

/// The position and Merkle branch reported for one confirmed transaction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InclusionProof {
    pub position: u32,
    pub branch: Vec<TxMerkleNode>,
    /// The first transaction of the block with its branch, which shows the depth of the tree.
    pub coinbase: Option<(Transaction, Vec<TxMerkleNode>)>,
}

impl InclusionProof {
    pub(super) fn root(&self, transaction: &Transaction) -> Result<TxMerkleNode, Error> {
        // A 64-byte transaction is indistinguishable from an inner tree node.
        if self.branch.len() > MAX_MERKLE_DEPTH
            || u64::from(self.position) >> self.branch.len() != 0
            || transaction.base_size() == 64
        {
            return Err(Error::Chain);
        }
        let mut node = transaction.compute_txid().to_byte_array();
        let mut unclear = false;
        for (level, sibling) in self.branch.iter().enumerate() {
            let sibling = sibling.to_byte_array();
            let right = self.position >> level & 1 == 1;
            // An odd row repeats its last node, which must not prove a second position.
            if right && sibling == node {
                return Err(Error::Chain);
            }
            let pair = if right {
                [sibling, node]
            } else {
                [node, sibling]
            }
            .concat();
            // A 64-byte transaction that can be mined has one input, one output and four script bytes.
            let script = usize::from(pair[41]);
            unclear |= pair[4] == 1
                && script <= 4
                && pair[46 + script] == 1
                && usize::from(pair[55 + script]) == 4 - script;
            node = sha256d::Hash::hash(&pair).to_byte_array();
        }
        let root = TxMerkleNode::from_byte_array(node);
        // Such a transaction could pass for a node above a transaction that is in no block. Senders can
        // give honest nodes the same form, so the depth of the first transaction decides.
        if unclear && !(self.position == 0 && transaction.is_coinbase()) {
            let (coinbase, branch) = self.coinbase.as_ref().ok_or(Error::Chain)?;
            let first = Self {
                position: 0,
                branch: branch.clone(),
                coinbase: None,
            };
            if !coinbase.is_coinbase()
                || branch.len() != self.branch.len()
                || first.root(coinbase)? != root
            {
                return Err(Error::Chain);
            }
        }
        Ok(root)
    }
}

impl SignetHeaderPath {
    /// The empty mainnet path that ends at the fixed checkpoint of its chain.
    pub fn mainnet_checkpoint(chain: ChainKind) -> Result<Self, Error> {
        let checkpoint: Checkpoint = serde_json::from_str(include_str!(
            "../../../../specs/chain-profiles/mainnet-header-checkpoint.json"
        ))
        .map_err(|_| Error::Config)?;
        let raw = match chain {
            ChainKind::Bitcoin => checkpoint.recent_header_hex.bitcoin,
            ChainKind::Purity => checkpoint.recent_header_hex.purity,
        };
        let recent = raw
            .iter()
            .map(|raw| decode_header(raw))
            .collect::<Result<Vec<_>, _>>()?;
        if recent.len() != MEDIAN_WINDOW {
            return Err(Error::Config);
        }
        let network = PublicNetwork::Mainnet;
        let first = network.activation_height() - MEDIAN_WINDOW as u64;
        let anchor = (ASERT_ANCHOR - first) as usize;
        let difficulty = match chain {
            // The anchor height is also the first block of a Bitcoin difficulty period.
            ChainKind::Bitcoin => Difficulty::Retarget {
                period_start: recent[anchor].time,
            },
            ChainKind::Purity => Difficulty::Asert {
                anchor: recent[anchor].bits,
                time: recent[anchor - 1].time,
            },
        };
        Ok(Self {
            chain,
            network,
            difficulty: Some(difficulty),
            max_header_time: recent
                .iter()
                .map(|header| header.time)
                .max()
                .ok_or(Error::Config)?,
            recent: recent.into(),
            height: network.checkpoint_height(),
            segment_work: Work::from_be_bytes([0; 32]),
            verified: Arc::default(),
            electrum_window: None,
        })
    }

    /// Authenticates mainnet headers that follow the fixed checkpoint of their chain.
    pub fn from_mainnet_headers(chain: ChainKind, encoded: &[u8]) -> Result<Self, Error> {
        let mut path = Self::mainnet_checkpoint(chain)?;
        path.extend(encoded)?;
        Ok(path)
    }

    /// The part of this path that ends at an earlier block.
    fn shortened(&self, height: u64) -> Result<Self, Error> {
        let mut path = Self::mainnet_checkpoint(self.chain)?;
        if self.network != path.network || !(path.height..=self.height).contains(&height) {
            return Err(Error::Chain);
        }
        path.height = height;
        path.verified = self.verified.clone();
        for position in path.verified.iter().take(path.positions().len()) {
            path.recent.pop_front();
            path.recent.push_back(position.header);
            path.segment_work = position.work;
            path.max_header_time = path.max_header_time.max(position.header.time);
        }
        let period = height - height % RETARGET_BLOCKS;
        if let (Some(Difficulty::Retarget { .. }), Ok(first)) =
            (path.difficulty, path.position(period))
        {
            path.difficulty = Some(Difficulty::Retarget {
                period_start: first.header.time,
            });
        }
        Ok(path)
    }

    /// Authenticates consecutive headers that branch from, or belong to, this path.
    pub fn with_headers(&self, start: u64, encoded: &[u8]) -> Result<Self, Error> {
        let known = encoded
            .chunks_exact(Header::SIZE)
            .zip(start..)
            .take_while(|(raw, height)| {
                deserialize::<Header>(raw).is_ok_and(|header| {
                    self.position(*height)
                        .is_ok_and(|known| known.header == header)
                })
            })
            .count();
        let parent = (start + known as u64).checked_sub(1).ok_or(Error::Chain)?;
        let mut path = self.shortened(parent)?;
        if known == 0 || known * Header::SIZE != encoded.len() {
            path.extend(&encoded[known * Header::SIZE..])?;
        }
        Ok(path)
    }

    /// Adopts headers from the service, unless they end a chain with less work than the known one.
    /// Returns whether the known chain holds them.
    pub fn adopt(
        &mut self,
        start: u64,
        encoded: &[u8],
        observed_at_utc: u64,
    ) -> Result<bool, Error> {
        let next = self.with_headers(start, encoded)?;
        next.check_header_clock(observed_at_utc)?;
        if self.verified_block_hash(next.height).ok() == Some(next.tip_hash()) {
            return Ok(true);
        }
        // Competing blocks at one height have equal work, so the service decides between them.
        if next.segment_work < self.segment_work {
            return Ok(false);
        }
        *self = next;
        Ok(true)
    }

    /// Raw headers of the last `count` blocks through `height`.
    pub fn headers_through(&self, height: u64, count: usize) -> Result<Vec<u8>, Error> {
        let end = self.position_index(height)? + 1;
        Ok(self.verified[end.saturating_sub(count)..end]
            .iter()
            .flat_map(|position| serialize(&position.header))
            .collect())
    }

    /// Authenticates headers that follow the current tip. A failure leaves the path unchanged.
    pub fn extend(&mut self, encoded: &[u8]) -> Result<(), Error> {
        if encoded.is_empty()
            || !encoded.len().is_multiple_of(Header::SIZE)
            || encoded.len() / Header::SIZE > Self::MAX_ELECTRUM_HEADERS
        {
            return Err(Error::Response);
        }
        let pinned = self.network.activation_block_hash(self.chain);
        let mut next = self.clone();
        for bytes in encoded.chunks_exact(Header::SIZE) {
            let header: Header = deserialize(bytes).map_err(|_| Error::Response)?;
            next.check_mainnet_context(&header)?;
            // The context check fixed the claimed target to the required one.
            let hash = header
                .validate_pow(header.target())
                .map_err(|_| Error::Chain)?;
            next.append(header);
            if next.height == next.network.activation_height() && hash.to_string() != pinned {
                return Err(Error::Chain);
            }
        }
        *self = next;
        Ok(())
    }

    pub(super) fn check_mainnet_context(&self, header: &Header) -> Result<(), Error> {
        if header.prev_blockhash != self.tip_hash()
            || u64::from(header.time) <= self.tip_mtp()
            || header.bits != self.required_mainnet_bits()?
        {
            return Err(Error::Chain);
        }
        Ok(())
    }

    pub(super) fn required_mainnet_bits(&self) -> Result<CompactTarget, Error> {
        let tip = self.tip();
        match self.difficulty.ok_or(Error::Chain)? {
            Difficulty::Retarget { period_start } => {
                Ok(if (self.height + 1).is_multiple_of(RETARGET_BLOCKS) {
                    retarget(tip.bits, period_start, tip.time)
                } else {
                    tip.bits
                })
            }
            Difficulty::Asert { anchor, time } => {
                asert(anchor, time, tip.time, self.height - ASERT_ANCHOR)
            }
        }
    }

    pub(super) fn append(&mut self, header: Header) {
        self.segment_work = self.segment_work + header.work();
        let position = SignetPosition {
            hash: header.block_hash(),
            work: self.segment_work,
            parent_mtp: self.tip_mtp(),
            header,
        };
        let length = self.positions().len();
        let verified = Arc::make_mut(&mut self.verified);
        verified.truncate(length);
        verified.push(position);
        self.max_header_time = self.max_header_time.max(header.time);
        self.height += 1;
        self.recent.pop_front();
        self.recent.push_back(header);
        if let Some(Difficulty::Retarget { period_start }) = &mut self.difficulty {
            if self.height.is_multiple_of(RETARGET_BLOCKS) {
                *period_start = header.time;
            }
        }
    }

    /// Checks a confirmed row. Mainnet rows need a proof; Signet rows are trusted reports.
    pub fn check_inclusion(
        &self,
        height: u64,
        transaction: &Transaction,
        proof: Option<&InclusionProof>,
    ) -> Result<(), Error> {
        match (self.network, proof) {
            (PublicNetwork::Signet, None) => Ok(()),
            (PublicNetwork::Mainnet, Some(proof))
                if proof.root(transaction)? == self.position(height)?.header.merkle_root =>
            {
                Ok(())
            }
            _ => Err(Error::Chain),
        }
    }
}

/// Bitcoin's 2016-block rule. The first timestamp of a period may exceed the last one.
pub(super) fn retarget(last: CompactTarget, first_time: u32, last_time: u32) -> CompactTarget {
    CompactTarget::from_next_work_required(
        last,
        u64::from(last_time.saturating_sub(first_time)),
        &params::MAINNET,
    )
}

/// Bitcoin Purity `CalculateASERT` (aserti3) with the mainnet spacing and half-life.
pub(super) fn asert(
    anchor: CompactTarget,
    anchor_time: u32,
    parent_time: u32,
    height_delta: u64,
) -> Result<CompactTarget, Error> {
    let blocks = i64::try_from(height_delta).map_err(|_| Error::Chain)? + 1;
    let drift = i64::from(parent_time) - i64::from(anchor_time) - BLOCK_SPACING * blocks;
    let exponent = drift.checked_mul(65_536).ok_or(Error::Chain)? / ASERT_HALF_LIFE;
    let fraction = u128::from(exponent as u16);
    let factor = 65_536
        + ((195_766_423_245_049 * fraction
            + 971_821_376 * fraction * fraction
            + 5_127 * fraction * fraction * fraction
            + (1 << 47))
            >> 48);
    let reference = BigUint::from_bytes_be(&Target::from_compact(anchor).to_be_bytes());
    let limit = (BigUint::from(1_u8) << 224_u32) - 1_u8;
    let shift = (exponent >> 16) - 16;
    let scaled = reference * factor;
    let target = if shift <= 0 {
        scaled >> shift.unsigned_abs()
    } else {
        // Any larger shift already exceeds the 224-bit limit.
        scaled << shift.min(256)
    };
    let bytes = target.clamp(BigUint::from(1_u8), limit).to_bytes_be();
    let mut value = [0; 32];
    value[32 - bytes.len()..].copy_from_slice(&bytes);
    Ok(Target::from_be_bytes(value).to_compact_lossy())
}
