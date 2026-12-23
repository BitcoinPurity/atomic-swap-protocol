#[path = "common/journal.rs"]
mod fixture_journal;

use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::Path,
};

fn run() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("fixture flag required".into());
    }
    let mut bytes = Vec::new();
    std::io::stdin().take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err("request too large".into());
    }
    let request: Value = serde_json::from_slice(&bytes)?;
    let operation = request["operation"].as_str().ok_or("operation required")?;
    let approval_exit = request
        .get("approval_exit_phase")
        .map(|v| v.as_str().ok_or("approval phase required"))
        .transpose()?;
    if !matches!(operation, "inspect" | "resolve")
        || request["public_fixture_journal_key_byte"] != 41
        || approval_exit.is_some_and(|v| !matches!(v, "before_decision" | "after_decision"))
        || (approval_exit.is_some()
            && (operation != "resolve"
                || request["approve"] != true
                || request.get("checkpoint_exit_phase").is_some()))
    {
        return Err("fixture selector rejected".into());
    }
    let path = Path::new(request["journal_path"].as_str().ok_or("journal required")?);
    let checkpoint = Path::new(
        request["checkpoint_path"]
            .as_str()
            .ok_or("checkpoint required")?,
    );
    if !path.is_absolute() || !checkpoint.is_absolute() || !path.is_file() || !checkpoint.is_file()
    {
        return Err("existing guarded fixture required".into());
    }
    let trade = request["trade_id"].as_str().ok_or("trade required")?;
    let order = request["order_id"].as_str().ok_or("order required")?;
    let mut journal = fixture_journal::open(&request, path, false)?;
    let (_, source) = journal.load(trade)?.ok_or("source required")?;
    let context = &source["signed_agreement_transcript"]["order"]["payload"]["context"];
    let assets = ApprovedAssetLimits {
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
    if source["signed_agreement_transcript"]["order"]["event_id"] != order {
        return Err("order binding required".into());
    }
    let mut calls = 0;
    let mut review = Value::Null;
    let mut result = Value::Null;
    if operation == "resolve" {
        let config = &request["backends"];
        let mut backends = Vec::new();
        for name in ["purity", "bitcoin"] {
            let data = &config[name];
            let profile = RegtestRuntimeProfile::parse(&std::fs::read(
                data["profile_path"].as_str().ok_or("profile required")?,
            )?)?;
            if profile.chain().as_str() != name {
                return Err("regtest Electrum profile does not match chain".into());
            }
            backends.push(ElectrumBackend::from_runtime_profile(
                data["electrum_url"]
                    .as_str()
                    .ok_or("Electrum URL required")?,
                &profile,
            )?);
        }
        let policy: purity_swap_runtime::LocalMakerCancellationPolicy =
            serde_json::from_value(request["policy"].clone())?;
        let outcomes = purity_swap_runtime::poll_durable_regtest_cancelled_maker_inventories(
            &mut journal,
            &assets,
            [&backends[0], &backends[1]],
            &BTreeMap::from([(trade.to_owned(), policy)]),
            |_, record| {
                calls += 1;
                review = serde_json::to_value(record).expect("public review");
                if approval_exit == Some("before_decision") {
                    println!("{}", json!({"fixture_approval_exit":"before_decision"}));
                    std::io::stdout().flush().expect("marker flush");
                    std::process::exit(91);
                }
                let approved = request["approve"] == true;
                if approval_exit == Some("after_decision") {
                    println!("{}", json!({"fixture_approval_exit":"after_decision"}));
                    std::io::stdout().flush().expect("marker flush");
                    std::process::exit(92);
                }
                approved
            },
        )?;
        let outcome = outcomes
            .into_iter()
            .next()
            .ok_or("outcome required")?
            .result?;
        result = outcome.map(|r| json!({"resolution":r.resolution,"already_recorded":r.already_recorded,"evidence":r.evidence})).unwrap_or(Value::Null);
    }
    let (revision, state) = journal.load(order)?.ok_or("order required")?;
    println!(
        "{}",
        json!({"result":result,"approval_calls":calls,"review":review,"order_revision":revision,
        "inventory":state["inventory"],"record":state["maker_inventory_resolutions"][trade]})
    );
    Ok(())
}

fn main() {
    if run().is_err() {
        eprintln!("cancel inventory checkpoint fixture rejected");
        std::process::exit(1);
    }
}
