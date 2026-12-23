use bitcoin::{blockdata::constants::genesis_block, Network};
use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use serde_json::json;

pub fn unavailable_electrum(chain: &str, port: u16) -> ElectrumBackend {
    let profile = electrum_profile(chain, &"11".repeat(32));
    ElectrumBackend::from_runtime_profile(&format!("tcp://127.0.0.1:{port}"), &profile).unwrap()
}

pub fn electrum_profile(chain: &str, anchor_hash: &str) -> RegtestRuntimeProfile {
    RegtestRuntimeProfile::parse(
        &serde_json::to_vec(&json!({
            "profile_version":"1",
            "chain":chain,
            "network":"regtest",
            "runtime_enabled":true,
            "decimals":"8",
            "max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{
                "genesis_hash":genesis_block(Network::Regtest).block_hash().to_string(),
                "anchor_height":"1",
                "anchor_hash":anchor_hash
            }
        }))
        .unwrap(),
    )
    .unwrap()
}
