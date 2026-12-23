use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    dispatch_regtest_emergency_first_redeem, prepare_regtest_emergency_first_redeem,
    recover_signed_agreement_transcript, stage_regtest_emergency_first_redeem, Journal,
    SqliteCheckpointStore,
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
            "record":state["emergency_first_redeem"],"queued":state["queued_first_redeem"],"secret_recorded":state.get("observed_secret").is_some(),"watch_reorg_pending":state["watch_reorg_pending"],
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
    let source = matches!(
        request["operation"].as_str(),
        Some("source_redeem" | "observe_secret")
    );
    let leg = if source { "second" } else { "first" };
    let profile = if terms[leg]["chain_profile"] == base.id() {
        &base
    } else {
        &quote
    };
    if request["operation"] == "observe_secret" {
        let backend = ElectrumBackend::from_runtime_profile(
            request["electrum_url"]
                .as_str()
                .ok_or("Electrum URL required")?,
            profile,
        )?;
        let agreement = recover_signed_agreement_transcript(&journal, trade, &assets)?;
        let point = purity_swap_runtime::owned_frozen_regtest_htlc_outpoint(&journal, &agreement)?;
        let (_, _, txid) = purity_swap_runtime::observe_and_record_regtest_secret_with_backend(
            &mut journal,
            revision,
            &agreement,
            point,
            &backend,
        )?;
        println!(
            "{}",
            json!({"source_txid":txid.to_string(),"secret_recorded":true})
        );
        return Ok(());
    }
    let mode = request["mode"].as_str().unwrap_or("approve");
    let mutate = |phase: &str| -> Result<(), Box<dyn std::error::Error>> {
        if mode == format!("{phase}_tip") || mode == format!("{phase}_slow") {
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
    if request["operation"] == "source_redeem" {
        let agreement = recover_signed_agreement_transcript(&journal, trade, &assets)?;
        let point = purity_swap_runtime::owned_frozen_regtest_htlc_outpoint(&journal, &agreement)?;
        let leg = agreement.validated().second();
        let mut tx = leg
            .htlc
            .spend(point, leg.amount, leg.payout_script.clone(), 300, false)?;
        let mut key = [0; 32];
        key[31] = u8::try_from(request["source_scalar"].as_u64().ok_or("source scalar")?)?;
        let sig = purity_swap::sign_htlc_spend(
            &purity_swap::SpendIntent {
                contract: &leg.htlc,
                prevout: point,
                amount: leg.amount,
                destination: leg.payout_script.clone(),
                fee_cap: leg.fee_cap,
                min_net_amount: leg.min_net_amount,
                refund: false,
            },
            &purity_swap::SignRequest {
                unsigned_tx: tx.clone(),
            },
            &key,
        )?;
        tx.input[0].witness = bitcoin::Witness::from_slice(&[
            sig.to_vec(),
            vec![7; 32],
            vec![1],
            leg.htlc.script().into_bytes(),
        ]);
        println!(
            "{}",
            json!({"raw_hex":hex::encode(bitcoin::consensus::serialize(&tx)),"txid":tx.compute_txid().to_string()})
        );
        return Ok(());
    }
    let backend = ElectrumBackend::from_runtime_profile(
        request["electrum_url"]
            .as_str()
            .ok_or("Electrum URL required")?,
        profile,
    )?;
    if request["operation"] == "prepare" {
        let review = prepare_regtest_emergency_first_redeem(
            &journal,
            trade,
            &assets,
            &backend,
            request["fee_sat"].as_u64().unwrap_or(300),
            cap,
        );
        let review = match review {
            Ok(r) => r,
            Err(_) => {
                println!("{}", json!({"status":"review_rejected","signer_calls":0}));
                return Ok(());
            }
        };
        let calls = Cell::new(0);
        let result = stage_regtest_emergency_first_redeem(
            &mut journal,
            trade,
            &assets,
            &backend,
            &review,
            |_| {
                mutate("approval").unwrap();
                mode != "deny"
            },
            |intent, sign| {
                calls.set(calls.get() + 1);
                assert!(
                    !intent.refund && sign.unsigned_tx.input.iter().all(|i| i.witness.is_empty())
                );
                mutate("sign").unwrap();
                let scalar = if mode == "wrong_key" {
                    99
                } else {
                    request["redeem_scalar"].as_u64().unwrap()
                };
                let mut key = [0; 32];
                key[31] = u8::try_from(scalar).unwrap();
                purity_swap::sign_htlc_spend(intent, sign, &key)
            },
        );
        let output = match result {
            Ok(Some(txid)) => json!({"status":"staged","txid":txid.to_string()}),
            Ok(None) => json!({"status":"not_approved"}),
            Err(_) => json!({"status":"rejected"}),
        };
        let after = journal.load(trade)?.ok_or("state")?;
        let mut preserved = after.1.clone();
        for field in ["emergency_first_redeem", "queued_first_redeem"] {
            match state.get(field) {
                Some(v) => preserved[field] = v.clone(),
                None => {
                    preserved.as_object_mut().unwrap().remove(field);
                }
            }
        }
        assert_eq!(preserved, state);
        println!(
            "{}",
            json!({"result":output,"review":review,"signer_calls":calls.get(),"revision":after.0,"state_preserved":true,
            "recovery_only":after.1["recovery_only"]})
        );
    } else if request["operation"] == "dispatch" {
        let result = dispatch_regtest_emergency_first_redeem(
            &mut journal,
            trade,
            &assets,
            &backend,
            cap,
            |_| {
                mutate("approval").unwrap();
                mode != "deny"
            },
        );
        println!(
            "{}",
            match result {
                Ok(result) => json!({"result":result}),
                Err(_) => json!({"status":"rejected"}),
            }
        );
    } else {
        return Err("operation".into());
    }
    Ok(())
}
