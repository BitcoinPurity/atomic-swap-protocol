use purity_chain_backends::{ElectrumBackend, Error, RegtestRuntimeProfile};
use serde::Deserialize;
use serde_json::json;
use std::{
    io::{self, Read},
    path::PathBuf,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProbeRequest {
    schema: String,
    electrum_url: String,
    profile_path: PathBuf,
    expected_tip_hash: bitcoin::BlockHash,
    target_blocks: u32,
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    io::stdin().take(16_385).read_to_end(&mut bytes)?;
    if bytes.len() > 16_384 {
        return Err(Error::Config.into());
    }
    let request: ProbeRequest = serde_json::from_slice(&bytes)?;
    if request.schema != "regtest-electrum-fee-probe-v1" {
        return Err(Error::Config.into());
    }
    let profile = RegtestRuntimeProfile::parse(&std::fs::read(request.profile_path)?)?;
    let backend = ElectrumBackend::from_runtime_profile(&request.electrum_url, &profile)?;
    let observation = backend.estimate_fee(request.target_blocks, profile.id())?;
    if observation.tip.tip_hash != request.expected_tip_hash.to_string() {
        return Err(Error::Chain.into());
    }
    println!(
        "{}",
        json!({
            "schema": request.schema,
            "source": "electrum",
            "chain": profile.chain().as_str(),
            "profile": profile.id(),
            "tip_hash": observation.tip.tip_hash,
            "tip_height": observation.tip.height,
            "target_blocks": request.target_blocks,
            "sat_per_kvb": observation.estimate.map(|estimate| estimate.sat_per_kvb.to_string()),
            "funds_authorized": false,
            "broadcast_authorized": false,
        })
    );
    Ok(())
}

fn main() {
    if run().is_err() {
        eprintln!("native fee probe failed");
        std::process::exit(1);
    }
}
