use super::Error;
use bitcoin::{blockdata::constants::genesis_block, Network};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainKind {
    Bitcoin,
    Purity,
}

impl ChainKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bitcoin => "bitcoin",
            Self::Purity => "purity",
        }
    }

    pub(crate) fn validate_node_version(self, info: &Value) -> Result<(), Error> {
        let expected = match self {
            Self::Bitcoin => 310_100,
            Self::Purity => 290_400,
        };
        if info["version"].as_u64() == Some(expected) {
            Ok(())
        } else {
            Err(Error::Chain)
        }
    }
}

#[derive(Debug, Clone)]
pub struct RegtestRuntimeProfile {
    id: String,
    chain: ChainKind,
    anchor_height: u64,
    anchor_hash: String,
}

impl RegtestRuntimeProfile {
    pub fn parse(raw: &[u8]) -> Result<Self, Error> {
        let value = purity_wire::parse_strict(raw).map_err(|_| Error::Config)?;
        let root = value.as_object().ok_or(Error::Config)?;
        let identity = value["identity"].as_object().ok_or(Error::Config)?;
        if root.len() != 8
            || identity.len() != 3
            || value["profile_version"] != "1"
            || value["network"] != "regtest"
            || value["runtime_enabled"] != true
            || value["decimals"] != "8"
            || value["max_money"] != "2100000000000000"
            || value["identity"]["genesis_hash"]
                != genesis_block(Network::Regtest).block_hash().to_string()
            || value["capabilities"]
                != serde_json::json!(["bip113", "bip34", "cltv", "p2wpkh", "p2wsh", "sha256"])
        {
            return Err(Error::Config);
        }
        let chain = match value["chain"].as_str() {
            Some("bitcoin") => ChainKind::Bitcoin,
            Some("purity") => ChainKind::Purity,
            _ => return Err(Error::Config),
        };
        let anchor_height =
            purity_wire::uint(&value["identity"]["anchor_height"]).map_err(|_| Error::Config)?;
        let anchor_hash = value["identity"]["anchor_hash"]
            .as_str()
            .ok_or(Error::Config)?;
        if !(1..=10_000).contains(&anchor_height)
            || anchor_hash.len() != 64
            || !anchor_hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || anchor_hash.bytes().all(|b| b == b'0')
            || anchor_hash == genesis_block(Network::Regtest).block_hash().to_string()
        {
            return Err(Error::Config);
        }
        let id =
            purity_wire::digest("Purity/ChainProfile/v1", &value).map_err(|_| Error::Config)?;
        Ok(Self {
            id,
            chain,
            anchor_height,
            anchor_hash: anchor_hash.into(),
        })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn chain(&self) -> ChainKind {
        self.chain
    }

    pub fn validate_node_version(&self, info: &Value) -> Result<(), Error> {
        self.chain.validate_node_version(info)
    }

    pub fn anchor_height(&self) -> u64 {
        self.anchor_height
    }

    pub fn anchor_hash(&self) -> &str {
        &self.anchor_hash
    }
}
