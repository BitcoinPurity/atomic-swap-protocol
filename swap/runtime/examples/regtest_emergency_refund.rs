use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    dispatch_queued_regtest_refund_with_electrum, dispatch_regtest_emergency_refund,
    dispatch_regtest_emergency_refund_with_replacement, prepare_regtest_emergency_refund,
    prepare_regtest_emergency_refund_with_replacement, recover_signed_agreement_transcript,
    stage_regtest_emergency_refund, stage_regtest_emergency_refund_with_replacement, Journal,
    LocalRefundReplacementPolicy, SqliteCheckpointStore,
};
use serde_json::{json, Value};
use std::{
    cell::Cell,
    fs,
    io::{self, Read},
    path::Path,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("fixture flag required".into());
    }
    let mut bytes = Vec::new();
    io::stdin().take(65536).read_to_end(&mut bytes)?;
    let request: Value = serde_json::from_slice(&bytes)?;
    let path = Path::new(request["journal_path"].as_str().ok_or("journal")?);
    let checkpoint = Path::new(request["checkpoint_path"].as_str().ok_or("checkpoint")?);
    let trade = request["trade_id"].as_str().ok_or("trade")?;
    let mut journal =
        Journal::open_guarded(path, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
    if request["operation"] == "restore" {
        let package = journal.export_recovery(trade, &[59; 32])?;
        let target = Path::new(request["target_path"].as_str().ok_or("target")?);
        let target_checkpoint = Path::new(
            request["target_checkpoint"]
                .as_str()
                .ok_or("target checkpoint")?,
        );
        if target.exists() || target_checkpoint.exists() {
            return Err("fresh fixture target".into());
        }
        let mut restored = Journal::create_guarded(
            target,
            &[42; 32],
            SqliteCheckpointStore::open(target_checkpoint)?,
        )?;
        restored.import_recovery(&package, &[59; 32])?;
        println!(
            "{}",
            json!({"recovery_only":restored.load(trade)?.ok_or("state")?.1["recovery_only"],"pending":restored.pending(trade)?.len()})
        );
        return Ok(());
    }
    let (revision, state) = journal.load(trade)?.ok_or("state")?;
    if request["operation"] == "inspect" {
        println!(
            "{}",
            json!({"revision":revision,"recovery_only":state["recovery_only"],"pending":journal.pending(trade)?.len(),
            "records":state["emergency_refunds"],"watch_reorg_pending":state["watch_reorg_pending"],
            "secret_exposure_possible":state["secret_exposure_possible"],"restored_revision":state["restored_revision"],
            "refund_attempts":state["refund_attempts"],"refund_confirmed_blocks":state["refund_confirmed_blocks"],
            "pending_action_ids":journal.pending(trade)?.iter().map(|a|a.id.clone()).collect::<Vec<_>>()})
        );
        return Ok(());
    }
    let terms = &state["signed_agreement_transcript"]["accept"]["payload"]["settlement"];
    let ctx = &terms["context"];
    let base = RegtestRuntimeProfile::parse(&fs::read(
        request["base_profile_path"]
            .as_str()
            .ok_or("base profile")?,
    )?)?;
    let quote = RegtestRuntimeProfile::parse(&fs::read(
        request["quote_profile_path"]
            .as_str()
            .ok_or("quote profile")?,
    )?)?;
    let assets = ApprovedAssetLimits {
        base_asset_profile: ctx["base_asset_profile"].as_str().ok_or("base asset")?,
        quote_asset_profile: ctx["quote_asset_profile"].as_str().ok_or("quote asset")?,
        base_chain_profile: base.id(),
        quote_chain_profile: quote.id(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let first = state["ready_event"]["payload"]["sender_role"] == "Initiator";
    let leg = if first { "first" } else { "second" };
    let profile = if terms[leg]["chain_profile"] == base.id() {
        &base
    } else {
        &quote
    };
    let backend = ElectrumBackend::from_runtime_profile(
        request["electrum_url"].as_str().ok_or("Electrum URL")?,
        profile,
    )?;
    let mode = request["mode"].as_str().unwrap_or("approve");
    let mutate = |phase: &str| -> Result<(), Box<dyn std::error::Error>> {
        if mode == format!("{phase}_tip")
            || mode == format!("{phase}_package")
            || mode == format!("{phase}_slow")
        {
            let marker = Path::new(request["callback_marker"].as_str().ok_or("marker")?);
            let resume = Path::new(request["callback_continue"].as_str().ok_or("continue")?);
            fs::write(marker, b"ready")?;
            let start = std::time::Instant::now();
            while !resume.exists() {
                if start.elapsed() > std::time::Duration::from_secs(15) {
                    return Err("fixture callback timeout".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        } else if mode == format!("{phase}_writer") {
            let _new =
                Journal::open_guarded(path, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
        }
        Ok(())
    };
    let cap = request["max_fee_sat"].as_u64().unwrap_or(1000);
    let replacement = request["operation"] == "prepare_replacement"
        || request["operation"] == "dispatch_replacement";
    let policy = LocalRefundReplacementPolicy {
        max_fee_sat: cap,
        min_fee_increment_sat: request["min_fee_increment_sat"].as_u64().unwrap_or(100),
    };
    if request["operation"] == "prepare" || request["operation"] == "prepare_replacement" {
        let review = if replacement {
            prepare_regtest_emergency_refund_with_replacement(
                &journal,
                trade,
                &assets,
                &backend,
                request["fee_sat"].as_u64().unwrap_or(600),
                policy,
            )
        } else {
            prepare_regtest_emergency_refund(
                &journal,
                trade,
                &assets,
                &backend,
                request["fee_sat"].as_u64().unwrap_or(300),
                cap,
            )
        };
        let review = match review {
            Ok(r) => r,
            Err(_) => {
                println!("{}", json!({"status":"review_rejected","signer_calls":0}));
                return Ok(());
            }
        };
        let calls = Cell::new(0);
        let approve = |_: &purity_swap_runtime::EmergencyRefundReview| {
            mutate("approval").unwrap();
            mode != "deny"
        };
        let signer = |intent: &purity_swap::SpendIntent<'_>, sign: &purity_swap::SignRequest| {
            calls.set(calls.get() + 1);
            assert!(intent.refund && sign.unsigned_tx.input.iter().all(|i| i.witness.is_empty()));
            mutate("sign").unwrap();
            let scalar = if mode == "wrong_key" {
                99
            } else {
                request["refund_scalar"].as_u64().unwrap()
            };
            let mut key = [0; 32];
            key[31] = u8::try_from(scalar).unwrap();
            purity_swap::sign_htlc_spend(intent, sign, &key)
        };
        let result = if replacement && mode != "initial_stage" {
            stage_regtest_emergency_refund_with_replacement(
                &mut journal,
                trade,
                &assets,
                &backend,
                &review,
                approve,
                signer,
            )
        } else {
            stage_regtest_emergency_refund(
                &mut journal,
                trade,
                &assets,
                &backend,
                &review,
                approve,
                signer,
            )
        };
        let output = match result {
            Ok(Some(txid)) => json!({"status":"staged","txid":txid.to_string()}),
            Ok(None) => json!({"status":"not_approved"}),
            Err(_) => json!({"status":"rejected"}),
        };
        let after = journal.load(trade)?.ok_or("state")?;
        let mut preserved = after.1.clone();
        match state.get("emergency_refunds") {
            Some(v) => preserved["emergency_refunds"] = v.clone(),
            None => {
                preserved
                    .as_object_mut()
                    .unwrap()
                    .remove("emergency_refunds");
            }
        }
        assert_eq!(preserved, state);
        println!(
            "{}",
            json!({"result":output,"review":review,"signer_calls":calls.get(),"revision":after.0,"state_preserved":true,
            "recovery_only":after.1["recovery_only"]})
        );
    } else if request["operation"] == "dispatch" || request["operation"] == "dispatch_replacement" {
        let approval = std::cell::RefCell::new(Value::Null);
        let approve = |value: &Value| {
            *approval.borrow_mut() = value.clone();
            mutate("approval").unwrap();
            mode != "deny"
        };
        let result = if replacement {
            dispatch_regtest_emergency_refund_with_replacement(
                &mut journal,
                trade,
                &assets,
                &backend,
                policy,
                approve,
            )
        } else {
            dispatch_regtest_emergency_refund(&mut journal, trade, &assets, &backend, cap, approve)
        };
        println!(
            "{}",
            match result {
                Ok(result) => json!({"result":result,"approval":approval.into_inner()}),
                Err(_) => json!({"status":"rejected","approval":approval.into_inner()}),
            }
        );
    } else if request["operation"] == "ordinary_dispatch" {
        let agreement = recover_signed_agreement_transcript(&journal, trade, &assets)?;
        let calls = Cell::new(0);
        let status = dispatch_queued_regtest_refund_with_electrum(
            &mut journal,
            &agreement,
            &backend,
            cap,
            |review| {
                calls.set(calls.get() + 1);
                request["allow_broadcast"] == true
                    && request["approved_txid"] == review.txid.to_string()
                    && request["approved_wtxid"] == review.wtxid.to_string()
            },
        )?;
        println!("{}", json!({"status":status,"broadcast_calls":calls.get()}));
    } else {
        return Err("operation".into());
    }
    Ok(())
}
