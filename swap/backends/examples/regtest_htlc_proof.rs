use bitcoin::{Amount, BlockHash, OutPoint, ScriptBuf, TxOut, Wtxid};
use purity_chain_backends::{ElectrumBackend, Error, RegtestRuntimeProfile};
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
    expected_tip_hash: BlockHash,
    outpoint: OutPoint,
    funding_wtxid: Option<Wtxid>,
    script_pubkey: String,
    amount_sat: u64,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin().take(16_385).read_to_string(&mut input)?;
    if input.len() > 16_384 {
        return Err(Error::Config.into());
    }
    let request: Request = serde_json::from_str(&input)?;
    let profile = RegtestRuntimeProfile::parse(&std::fs::read(request.profile_path)?)?;
    let backend = ElectrumBackend::from_runtime_profile(&request.electrum_url, &profile)?;
    let script_pubkey = ScriptBuf::from_bytes(hex::decode(&request.script_pubkey)?);
    if !script_pubkey.is_p2wsh() || request.amount_sat == 0 {
        return Err(Error::Config.into());
    }
    let output = TxOut {
        script_pubkey,
        value: Amount::from_sat(request.amount_sat),
    };
    let (_, proof) = backend
        .observe_confirmed_htlc_output(request.outpoint, request.funding_wtxid, &output, 1, 30)
        .map_err(|_| Error::Chain)?;
    let inclusion = proof.inclusion();
    if inclusion.tip_hash != request.expected_tip_hash {
        return Err(Error::Chain.into());
    }
    println!(
        "{}",
        json!({
            "outpoint": proof.outpoint().to_string(),
            "block_hash": inclusion.block_hash,
            "height": inclusion.height,
            "confirmations": inclusion.confirmations,
            "profile": inclusion.profile,
        })
    );
    Ok(())
}
