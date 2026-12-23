#[path = "common/journal.rs"]
mod fixture_journal;

use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::*;
use serde_json::{json, Value};
use std::{
    cell::Cell,
    fs,
    io::{self, Read},
    path::Path,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(65536).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let at = request["agreement_at_utc"]
        .as_u64()
        .ok_or("agreement time")?;
    let path = std::env::var("PURITY_REGTEST_EVENTS_PATH")?;
    let events: Value = serde_json::from_slice(&fs::read(path)?)?;
    let event = |index: usize| {
        purity_wire::verify(
            serde_json::to_vec(&events[index]["event"])?.as_slice(),
            purity_wire::VerifyTime {
                now: at,
                future_tolerance: 0,
            },
        )
        .map_err(Box::<dyn std::error::Error>::from)
    };
    let order = event(0)?;
    let take = event(1)?;
    let accept = event(2)?;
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
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits)?;
    let trade = agreement.validated().trade_id();
    let source = fixture_journal::open(
        &request,
        Path::new(request["journal_path"].as_str().ok_or("source")?),
        false,
    )?;
    let before = source.load(trade)?.ok_or("source trade")?;
    let pending = source.pending(trade)?;
    let mut candidates = json!({});
    for (class, field, array) in [
        ("funding", "frozen_funding", false),
        ("cpfp", "funding_cpfp_attempts", true),
        ("cancel", "funding_cancel", false),
        ("cancel", "funding_cancel_replacements", true),
        ("refund", "refund_attempts", true),
        ("first_redeem", "queued_first_redeem", false),
        ("first_redeem", "first_redeem_replacements", true),
        ("second_redeem", "queued_second_redeem", false),
        ("second_redeem", "second_redeem_replacements", true),
    ] {
        if let Some(value) = before.1.get(field) {
            let rows = if array {
                value.as_array().ok_or("candidate array")?.as_slice()
            } else {
                std::slice::from_ref(value)
            };
            if !rows.is_empty() {
                let ids = candidates
                    .as_object_mut()
                    .ok_or("candidate map")?
                    .entry(class)
                    .or_insert_with(|| json!([]))
                    .as_array_mut()
                    .ok_or("candidate IDs")?;
                ids.extend(rows.iter().map(|row| row["txid"].clone()));
            }
        }
    }
    let required = request["required_class"].as_str().ok_or("required class")?;
    if candidates[required]
        .as_array()
        .is_none_or(|rows| rows.is_empty())
    {
        return Err("requested candidate class is absent".into());
    }
    let target = Path::new(request["target_journal_path"].as_str().ok_or("target")?);
    let checkpoint = Path::new(
        request["target_checkpoint_path"]
            .as_str()
            .ok_or("target checkpoint")?,
    );
    if !target.is_absolute()
        || !checkpoint.is_absolute()
        || target.exists()
        || checkpoint.exists()
        || target == checkpoint
        || target == Path::new(request["journal_path"].as_str().ok_or("source")?)
    {
        return Err("fresh distinct absolute fixture targets required".into());
    }
    let package = source.export_recovery(trade, &[59; 32])?;
    let mut restored =
        Journal::create_guarded(target, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
    restored.import_recovery(&package, &[59; 32])?;
    let mut expected = before.1.clone();
    expected["recovery_only"] = true.into();
    expected["restored_revision"] = before.0.into();
    expected["recovery_pending_actions"] = serde_json::to_value(&pending)?;
    let imported = restored.load(trade)?.ok_or("imported trade")?;
    if imported.1 != expected || !restored.pending(trade)?.is_empty() {
        return Err("import changed history or activated outbox".into());
    }
    let isolated_profile = RegtestRuntimeProfile::parse(&serde_json::to_vec(&json!({
        "profile_version":"1","chain":"bitcoin","network":"regtest","runtime_enabled":true,
        "decimals":"8","max_money":"2100000000000000",
        "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
        "identity":{"anchor_height":"1","anchor_hash":"11".repeat(32),
            "genesis_hash":bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).block_hash()}
    }))?)?;
    let isolated_electrum =
        ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &isolated_profile)?;
    let funding_policy = LocalFundingRiskPolicy {
        max_own_amount: 2_100_000_000_000_000,
        min_root_depth: 1,
        min_first_confirmations: 1,
        min_first_chainwork_delta: 1,
        max_fee_sat: 2_100_000_000_000_000,
        max_tip_age_seconds: 30,
        min_refund_headroom_seconds: 1,
    };
    let callback_calls = Cell::new(0u64);
    let mut results = json!({});
    macro_rules! probe {
        ($class:literal,$effect:expr,$empty:pat) => {
            if candidates.get($class).is_some() {
                let result = $effect;
                results[$class] = match result {
                    Err(StageFundingError::State) => json!("State"),
                    Ok($empty) => json!("NoPending"),
                    other => {
                        return Err(format!(
                            "isolated {} dispatch was not refused: {other:?}",
                            $class
                        )
                        .into())
                    }
                };
                if restored.load(trade)? != Some(imported.clone())
                    || !restored.pending(trade)?.is_empty()
                {
                    return Err("dispatch changed isolated history or outbox".into());
                }
            }
        };
    }
    if candidates.get("funding").is_some() {
        let frozen: bitcoin::Transaction = bitcoin::consensus::deserialize(&hex::decode(
            before.1["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or("frozen funding")?,
        )?)?;
        let inputs = frozen
            .input
            .iter()
            .map(|input| {
                Ok(OwnedFundingInput {
                    outpoint: input.previous_output,
                    pubkey: bitcoin::PublicKey::from_slice(
                        input.witness.nth(1).ok_or("funding witness")?,
                    )?,
                })
            })
            .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()?;
        let policy = LocalFundingQueuePolicy {
            change_pubkey: inputs.first().ok_or("funding input")?.pubkey,
            inputs,
            risk: funding_policy,
        };
        probe!(
            "funding",
            dispatch_recovered_regtest_funding(
                &mut restored,
                &agreement,
                (&isolated_electrum, &isolated_electrum),
                &policy,
                |_| {
                    callback_calls.set(callback_calls.get() + 1);
                    false
                }
            ),
            FundingDispatchStatus::NoPending
        );
    }
    if candidates.get("cpfp").is_some() {
        probe!(
            "cpfp",
            dispatch_queued_regtest_funding_cpfp_with_electrum(
                &mut restored,
                &agreement,
                &isolated_electrum,
                LocalCpfpDispatchPolicy {
                    max_fee_sat: 2_100_000_000_000_000,
                    min_fee_increment_sat: 1
                },
                |_| {
                    callback_calls.set(callback_calls.get() + 1);
                    false
                }
            ),
            FundingCpfpDispatchStatus::NoPending
        );
    }
    probe!(
        "cancel",
        dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut restored,
            &agreement,
            &isolated_electrum,
            |_| {
                callback_calls.set(callback_calls.get() + 1);
                false
            }
        ),
        FundingCancelDispatchStatus::NoPending
    );
    probe!(
        "refund",
        dispatch_queued_regtest_refund_with_electrum(
            &mut restored,
            &agreement,
            &isolated_electrum,
            2_100_000_000_000_000,
            |_| {
                callback_calls.set(callback_calls.get() + 1);
                false
            }
        ),
        RefundDispatchStatus::NoPending
    );
    probe!(
        "first_redeem",
        dispatch_queued_regtest_first_redeem_with_electrum(
            &mut restored,
            &agreement,
            &isolated_electrum,
            agreement.validated().first().fee_cap,
            |_| {
                callback_calls.set(callback_calls.get() + 1);
                false
            },
        ),
        RedeemDispatchStatus::NoPending
    );
    if candidates.get("second_redeem").is_some() {
        let risk = json!({"min_confirmations":1,"min_chainwork_delta":1,"mtp_advance":1,"mtp_lag":1,
            "confirmation_budget":1,"observation_budget":1,"reorg_margin":1,"fee_bump_margin":1,
            "max_age":30,"require_mempool":true,"require_replacement":true});
        let policy: LocalRevealDispatchPolicy = serde_json::from_value(
            json!({"reveal":{"first":risk,"second":risk,
            "latest_reveal":at+1000,"max_clock_uncertainty":1},"max_first_amount":2_100_000_000_000_000u64,
            "max_second_amount":2_100_000_000_000_000u64,"max_redeem_fee_sat":1000,
            "first_fee_budget_sat":1000,"second_fee_budget_sat":1000}),
        )?;
        probe!(
            "second_redeem",
            dispatch_recovered_regtest_second_redeem(
                &mut restored,
                &agreement,
                [&isolated_electrum, &isolated_electrum],
                &policy,
                |_| {
                    callback_calls.set(callback_calls.get() + 1);
                    false
                }
            ),
            RedeemDispatchStatus::NoPending
        );
    }
    if callback_calls.get() != 0
        || source.load(trade)? != Some(before)
        || serde_json::to_value(source.pending(trade)?)? != serde_json::to_value(pending)?
    {
        return Err("probe crossed money boundary or changed source".into());
    }
    println!(
        "{}",
        json!({"recovery_only":true,"pending":restored.pending(trade)?.len(),"state_preserved":true,
        "source_preserved":true,"callback_calls":callback_calls.get(),"candidates":candidates,"results":results})
    );
    Ok(())
}
