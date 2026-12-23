use bitcoin::{consensus::deserialize, BlockHash, Transaction};
use purity_chain_backends::{
    ElectrumBackend, Error, FundingInputLocator, FundingInputPolicy, RegtestRuntimeProfile,
    RegtestScriptSource,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    io::{self, Read},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Connection {
    electrum_url: String,
    profile_path: PathBuf,
    expected_tip_hash: BlockHash,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    intended: Connection,
    opposite: Connection,
    candidate_raw: String,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin().take(800_001).read_to_string(&mut input)?;
    if input.len() > 800_000 {
        return Err(Error::Config.into());
    }
    let request: Request = serde_json::from_str(&input)?;
    let candidate: Transaction = deserialize(&hex::decode(&request.candidate_raw)?)?;
    let [input] = candidate.input.as_slice() else {
        return Err(Error::Config.into());
    };
    let outpoint = input.previous_output;
    let root_height = 1;
    let connect = |connection: &Connection| -> Result<_, Box<dyn std::error::Error>> {
        let profile = RegtestRuntimeProfile::parse(&std::fs::read(&connection.profile_path)?)?;
        let backend = ElectrumBackend::from_runtime_profile(&connection.electrum_url, &profile)?;
        let path = backend
            .observe_regtest_headers_at(profile.id(), &[root_height])
            .map_err(|_| Error::Chain)?;
        if path.block_hash_at(path.tip_observation().height) != Some(connection.expected_tip_hash) {
            return Err(Error::Chain.into());
        }
        Ok((backend, path))
    };
    let (intended, intended_path) = connect(&request.intended)?;
    let (opposite, opposite_path) = connect(&request.opposite)?;
    let locator = FundingInputLocator {
        outpoint,
        root_txid: outpoint.txid,
        root_height,
        root_vout: outpoint.vout,
        intended_root_block: intended_path
            .block_hash_at(root_height)
            .ok_or(Error::Chain)?,
        opposite_root_block: opposite_path
            .block_hash_at(root_height)
            .ok_or(Error::Chain)?,
        steps: Vec::new(),
    };
    let checked = intended.recheck_regtest_funding_inputs(
        &opposite,
        &candidate,
        &[locator],
        &FundingInputPolicy {
            intended_path: &intended_path,
            opposite_path: &opposite_path,
            min_root_height: 0,
            min_root_depth: 100,
            now_utc: SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
            max_age_seconds: 30,
        },
    )?;
    println!(
        "{}",
        json!({
            "funding_txid":checked.funding_txid(),
            "root_txid":outpoint.txid,
            "verified_root_depth":checked.verified_root_depth(),
            "intended_profile":checked.profile(),
            "intended_tip":checked.intended_tip(),
            "opposite_tip":checked.opposite_tip(),
        })
    );
    Ok(())
}
