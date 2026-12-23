// Isolated regtest probe; never prints the observed preimage.
use bitcoin::{
    hashes::{sha256, Hash},
    Address, Network, OutPoint,
};
use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::observe_regtest_redeem_secret_with_backend;
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    str::FromStr,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut text = String::new();
    io::stdin().take(32_768).read_to_string(&mut text)?;
    let request: Value = serde_json::from_str(&text)?;
    let path = std::env::var("PURITY_REGTEST_EVENTS_PATH")?;
    let events: Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let now = events[0]["event"]["created_at"]
        .as_str()
        .ok_or("event time")?
        .parse::<u64>()?
        + 1;
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .unwrap()
                .as_bytes(),
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
    };
    let order = verify(0)?;
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().ok_or("base asset")?,
        quote_asset_profile: context["quote_asset_profile"]
            .as_str()
            .ok_or("quote asset")?,
        base_chain_profile: context["base_chain_profile"].as_str().ok_or("base chain")?,
        quote_chain_profile: context["quote_chain_profile"]
            .as_str()
            .ok_or("quote chain")?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &verify(1)?, &verify(2)?, &limits)?;
    let leg = agreement.validated().second();
    if request["operation"] == "describe" {
        println!(
            "{}",
            json!({"address":Address::from_script(&leg.htlc.script_pubkey(),Network::Regtest)?.to_string(),
            "script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()), "terms":agreement.validated().terms(),
            "chain":if context["base_chain_profile"] == leg.chain_profile {"purity"} else {"bitcoin"}})
        );
        return Ok(());
    }
    if request["operation"] != "observe" {
        return Err("unsupported probe operation".into());
    }
    let profile = RegtestRuntimeProfile::parse(&std::fs::read(
        request["profile_path"]
            .as_str()
            .ok_or("Electrum profile required")?,
    )?)?;
    let backend = ElectrumBackend::from_runtime_profile(
        request["electrum_url"]
            .as_str()
            .ok_or("Electrum URL required")?,
        &profile,
    )?;
    let outpoint = OutPoint::from_str(request["outpoint"].as_str().ok_or("outpoint")?)?;
    let result = observe_regtest_redeem_secret_with_backend(&agreement, outpoint, &backend);
    println!(
        "{}",
        match result {
            Ok((secret, txid)) =>
                json!({"observed":true,"source_txid":txid.to_string(),"secret_hash":sha256::Hash::hash(&secret).to_string(),"settlement_authorized":false}),
            Err(error) =>
                json!({"observed":false,"error":format!("{error:?}"),"settlement_authorized":false}),
        }
    );
    Ok(())
}
