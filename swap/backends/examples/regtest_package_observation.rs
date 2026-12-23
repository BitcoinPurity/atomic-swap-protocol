use purity_chain_backends::{ElectrumBackend, Error, RegtestRuntimeProfile, TransactionPollState};
use serde::Deserialize;
use serde_json::json;
use std::{
    io::{self, Read},
    path::PathBuf,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    electrum_url: String,
    profile_path: PathBuf,
    expected_tip_hash: bitcoin::BlockHash,
    txid: bitcoin::Txid,
    script_pubkey: String,
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().skip(1).collect::<Vec<_>>() != ["--public-regtest-fixtures"] {
        return Err(Error::Config.into());
    }
    let mut bytes = Vec::new();
    io::stdin().take(16_385).read_to_end(&mut bytes)?;
    if bytes.len() > 16_384 {
        return Err(Error::Config.into());
    }
    let request: Request = serde_json::from_slice(&bytes)?;
    let script = bitcoin::ScriptBuf::from_bytes(hex::decode(request.script_pubkey)?);
    if script.is_empty() {
        return Err(Error::Config.into());
    }
    let profile = RegtestRuntimeProfile::parse(&std::fs::read(request.profile_path)?)?;
    let backend = ElectrumBackend::from_runtime_profile(&request.electrum_url, &profile)?;
    let observed = backend
        .observe_script_transaction(request.txid, &script)
        .map_err(|_| Error::Response)?;
    let tip = observed.path.tip_observation();
    if tip.tip_hash != request.expected_tip_hash.to_string() {
        return Err(Error::Chain.into());
    }
    let (state, parent) = match observed.state {
        TransactionPollState::NotFound => ("not_found", None),
        TransactionPollState::Mempool(observation) => ("mempool", Some(observation.transaction)),
        TransactionPollState::Confirmed { observation, .. } => {
            ("confirmed", Some(observation.transaction))
        }
        TransactionPollState::Orphaned(_) => return Err(Error::Response.into()),
    };
    if parent.is_some_and(|tx| {
        !tx.output
            .iter()
            .any(|output| output.script_pubkey == script)
    }) {
        return Err(Error::Response.into());
    }
    println!(
        "{}",
        json!({
            "source": "electrum",
            "profile": profile.id(),
            "tip_hash": tip.tip_hash,
            "tip_height": tip.height,
            "txid": request.txid,
            "parent_state": state,
            "package_fee_state": "unsupported",
            "replacement_admission": "unsupported",
            "funds_authorized": false,
            "broadcast_authorized": false,
        })
    );
    Ok(())
}

fn main() {
    if run().is_err() {
        eprintln!("native package observation fixture failed");
        std::process::exit(1);
    }
}
