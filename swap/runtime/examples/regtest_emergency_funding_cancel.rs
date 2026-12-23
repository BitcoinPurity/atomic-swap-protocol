use bitcoin::ScriptBuf;
use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    dispatch_regtest_emergency_funding_cancel,
    dispatch_regtest_emergency_funding_cancel_with_replacement,
    prepare_regtest_emergency_funding_cancel,
    prepare_regtest_emergency_funding_cancel_with_replacement, recover_signed_agreement_transcript,
    stage_local_abort, stage_regtest_emergency_funding_cancel,
    stage_regtest_emergency_funding_cancel_with_replacement, EmergencyFundingCancelDispatchPolicy,
    Journal, LocalCancelFeePolicy, SqliteCheckpointStore,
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
    let r: Value = serde_json::from_slice(&bytes)?;
    let path = Path::new(r["journal_path"].as_str().ok_or("journal")?);
    let checkpoint = Path::new(r["checkpoint_path"].as_str().ok_or("checkpoint")?);
    let trade = r["trade_id"].as_str().ok_or("trade")?;
    let mut journal =
        Journal::open_guarded(path, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
    if r["operation"] == "restore" {
        let package = journal.export_recovery(trade, &[59; 32])?;
        let target = Path::new(r["target_path"].as_str().ok_or("target")?);
        let target_cp = Path::new(r["target_checkpoint"].as_str().ok_or("target checkpoint")?);
        if target.exists() || target_cp.exists() {
            return Err("fresh targets required".into());
        }
        let mut imported =
            Journal::create_guarded(target, &[42; 32], SqliteCheckpointStore::open(target_cp)?)?;
        imported.import_recovery(&package, &[59; 32])?;
        let (_, state) = imported.load(trade)?.ok_or("trade")?;
        println!(
            "{}",
            json!({"recovery_only":state["recovery_only"],"pending":imported.pending(trade)?.len()})
        );
        return Ok(());
    }
    let (_, state) = journal.load(trade)?.ok_or("trade")?;
    if r["operation"] == "inspect" {
        println!(
            "{}",
            json!({"recovery_only":state["recovery_only"],"pending":journal.pending(trade)?.len(),"candidate":state["funding_cancel"],"approval":state["emergency_funding_cancel"],"replacements":state["funding_cancel_replacements"],"replacement_approvals":state["emergency_funding_cancel_replacements"],"frozen":state["frozen_funding"],"abort":state["local_abort_event"],"risk":state["watch_reorg_pending"]})
        );
        return Ok(());
    }
    if r["operation"] == "inspect_reactivation" {
        let mut fields = vec![
            "recovery_only",
            "restored_revision",
            "recovery_authorizations",
            "funding_cancel",
            "funding_cancel_replacements",
            "emergency_funding_cancel",
            "emergency_funding_cancel_replacements",
            "frozen_funding",
            "local_abort_event",
            "watch_reorg_pending",
            "secret_exposure_possible",
            "funding_cancel_record",
            "funding_cancel_confirmed_blocks",
            "funding_cancel_original_confirmed",
            "emergency_refunds",
            "refund_attempts",
            "refund_confirmed_blocks",
        ];
        if r["include_input_locators"] == true {
            fields.push("funding_input_locators");
        }
        if r["include_cpfp_history"] == true {
            fields.extend(["funding_cpfp_attempts", "funding_cpfp_confirmed_blocks"]);
        }
        let mut view = serde_json::Map::new();
        for field in fields {
            view.insert(field.into(), state[field].clone());
        }
        view.insert(
            "pending_action_ids".into(),
            json!(journal
                .pending(trade)?
                .iter()
                .map(|a| &a.id)
                .collect::<Vec<_>>()),
        );
        println!("{}", Value::Object(view));
        return Ok(());
    }
    if r["operation"] == "forge_restore" {
        let target = Path::new(r["target_path"].as_str().ok_or("target")?);
        let target_cp = Path::new(r["target_checkpoint"].as_str().ok_or("target checkpoint")?);
        if target.exists() || target_cp.exists() {
            return Err("fresh targets required".into());
        }
        let mut proposed =
            Journal::create_guarded(target, &[42; 32], SqliteCheckpointStore::open(target_cp)?)?;
        let rejected = proposed.commit(trade, 0, &state, &[]).is_err();
        println!(
            "{}",
            json!({"rejected":rejected,"target_empty":proposed.load(trade)?.is_none(),"pending":proposed.pending(trade)?.len(),"source_preserved":journal.load(trade)?.ok_or("source")?.1==state})
        );
        return Ok(());
    }
    if r["operation"] == "tamper_cancel_history" {
        let (revision, mut proposed) = journal.load(trade)?.ok_or("trade")?;
        match r["mode"].as_str().ok_or("mode")? {
            "truncate" => {
                proposed["funding_cancel_replacements"]
                    .as_array_mut()
                    .ok_or("history")?
                    .pop();
            }
            "reorder" => proposed["funding_cancel_replacements"]
                .as_array_mut()
                .ok_or("history")?
                .reverse(),
            "predecessor" => {
                proposed["funding_cancel_replacements"][0]["previous_txid"] = "00".repeat(32).into()
            }
            "minimum" => {
                proposed["funding_cancel_replacements"][0]["min_fee_increment_sat"] = "1".into()
            }
            "initial" => {
                proposed
                    .as_object_mut()
                    .ok_or("state")?
                    .remove("funding_cancel");
            }
            "approval" => {
                proposed
                    .as_object_mut()
                    .ok_or("state")?
                    .remove("emergency_funding_cancel_replacements");
            }
            "termination" => proposed["funding_cancel_requested"] = false.into(),
            _ => return Err("unsupported history mutation".into()),
        }
        let pending = journal.pending(trade)?;
        let rejected = journal.commit(trade, revision, &proposed, &[]).is_err();
        println!(
            "{}",
            json!({"rejected":rejected,"state_preserved":journal.load(trade)?.ok_or("trade")?==(revision,state),
            "pending_preserved":serde_json::to_value(journal.pending(trade)?)?==serde_json::to_value(pending)?})
        );
        return Ok(());
    }
    let ctx = &state["signed_agreement_transcript"]["accept"]["payload"]["settlement"]["context"];
    let base =
        RegtestRuntimeProfile::parse(&fs::read(r["base_profile_path"].as_str().ok_or("base")?)?)?;
    let quote =
        RegtestRuntimeProfile::parse(&fs::read(r["quote_profile_path"].as_str().ok_or("quote")?)?)?;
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
    let agreement = recover_signed_agreement_transcript(&journal, trade, &assets)?;
    if r["operation"] == "abort" {
        let vectors: Value =
            serde_json::from_slice(&fs::read(std::env::var("PURITY_REGTEST_EVENTS_PATH")?)?)?;
        let mut body = vectors[9]["event"].clone();
        let o = body.as_object_mut().ok_or("body")?;
        o.remove("event_id");
        o.remove("signature");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        body["created_at"] = now.to_string().into();
        body["expires_at"] = (now + 3600).to_string().into();
        body["author_pubkey"] = state["ready_event"]["author_pubkey"].clone();
        body["payload"]["phase"] = if state["ready_event"]["payload"]["sender_role"] == "Initiator"
        {
            "WAIT_INITIATOR_CONFIRMATIONS"
        } else {
            "WAIT_PARTICIPANT_CONFIRMATIONS"
        }
        .into();
        let mut key = [0; 32];
        key[31] = if body["author_pubkey"] == agreement.validated().terms()["maker_pubkey"] {
            1
        } else {
            2
        };
        let event = purity_wire::sign(
            body,
            &key,
            &[0; 32],
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )?;
        stage_local_abort(&mut journal, &agreement, &event, now)?;
        println!("{}", json!({"abort":event.value()}));
        return Ok(());
    }
    let first = state["ready_event"]["payload"]["sender_role"] == "Initiator";
    let leg = if first {
        agreement.validated().first()
    } else {
        agreement.validated().second()
    };
    let profile = if leg.chain_profile == base.id() {
        &base
    } else {
        &quote
    };
    if r["operation"] == "ordinary_cpfp_prepare" {
        let (revision, _) = journal.load(trade)?.ok_or("trade")?;
        let mut key = [0; 32];
        key[31] = if profile.id() == base.id() { 10 } else { 20 };
        let txid = purity_swap_runtime::queue_regtest_funding_cpfp(
            &mut journal,
            trade,
            revision,
            &key,
            purity_swap_runtime::LocalCpfpFeePolicy {
                fee_sat: r["fee_sat"].as_u64().ok_or("fee")?,
                max_fee_sat: r["max_fee_sat"].as_u64().ok_or("cap")?,
                min_net_amount: 546,
                min_fee_increment_sat: r["min_fee_increment_sat"].as_u64().ok_or("step")?,
            },
        )?;
        println!("{}", json!({"txid":txid.to_string(),"ordinary":true}));
        return Ok(());
    }
    if r["operation"] == "ordinary_cpfp_dispatch" {
        let backend = ElectrumBackend::from_runtime_profile(
            r["electrum_url"].as_str().ok_or("Electrum URL")?,
            profile,
        )?;
        let calls = Cell::new(0);
        let status = purity_swap_runtime::dispatch_queued_regtest_funding_cpfp_with_electrum(
            &mut journal,
            &agreement,
            &backend,
            purity_swap_runtime::LocalCpfpDispatchPolicy {
                max_fee_sat: r["max_fee_sat"].as_u64().ok_or("cap")?,
                min_fee_increment_sat: r["min_fee_increment_sat"].as_u64().ok_or("step")?,
            },
            |review| {
                calls.set(calls.get() + 1);
                r["allow_broadcast"] == true
                    && r["approved_txid"] == review.txid.to_string()
                    && r["approved_wtxid"] == review.wtxid.to_string()
            },
        )?;
        println!("{}", json!({"status":status,"approval_calls":calls.get()}));
        return Ok(());
    }
    let backend = ElectrumBackend::from_runtime_profile(
        r["electrum_url"].as_str().ok_or("Electrum URL")?,
        profile,
    )?;
    if r["operation"] == "ordinary_dispatch" {
        let max_fee_sat = r["max_fee_sat"].as_u64().ok_or("cap")?;
        let result = purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut journal,
            &agreement,
            &backend,
            |review| {
                r["allow_broadcast"] == true
                    && r["approved_txid"] == review.txid.to_string()
                    && r["approved_wtxid"] == review.wtxid.to_string()
                    && review.fee_sat <= max_fee_sat
            },
        )?;
        println!("{}", json!({"status":result}));
        return Ok(());
    }
    let mode = r["mode"].as_str().unwrap_or("approve");
    let mutate = |phase: &str| -> Result<(), Box<dyn std::error::Error>> {
        if mode == format!("{phase}_writer") {
            let _new =
                Journal::open_guarded(path, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
        } else if mode.starts_with(&format!("{phase}_")) {
            fs::write(r["callback_marker"].as_str().ok_or("marker")?, b"ready")?;
            let start = std::time::Instant::now();
            let resume = Path::new(r["callback_continue"].as_str().ok_or("continue")?);
            while !resume.exists() {
                if start.elapsed() > std::time::Duration::from_secs(15) {
                    return Err("callback timeout".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
        Ok(())
    };
    let fee = r["fee_sat"].as_u64().unwrap_or(6000);
    let cap = r["max_fee_sat"].as_u64().unwrap_or(10000);
    let step = r["min_fee_increment_sat"].as_u64().unwrap_or(1000);
    let replacement = r["replacement"] == true;
    let input_keys = r
        .get("input_scalars")
        .map(|value| {
            let scalars = value.as_array().ok_or("input scalars")?;
            if !(1..=16).contains(&scalars.len()) {
                return Err("input scalar count".into());
            }
            scalars
                .iter()
                .map(|value| {
                    let scalar = value.as_u64().ok_or("public test scalar")?;
                    if ![10, 20, 50, 60].contains(&scalar) {
                        return Err("unknown public test scalar".into());
                    }
                    let mut key = [0; 32];
                    key[31] = scalar as u8;
                    Ok(key)
                })
                .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()
        })
        .transpose()?;
    if r["operation"] == "ordinary_prepare" {
        let (revision, state) = journal.load(trade)?.ok_or("trade")?;
        let revision = if state["funding_cancel_requested"] == true {
            revision
        } else {
            purity_swap_runtime::begin_regtest_funding_cancel_after_abort(
                &mut journal,
                &agreement,
                revision,
            )?
        };
        let mut key = [0; 32];
        key[31] = if profile.id() == base.id() { 10 } else { 20 };
        let txid = purity_swap_runtime::queue_regtest_funding_cancel_with_signer(
            &mut journal,
            &agreement,
            revision,
            &backend,
            ScriptBuf::from_bytes(hex::decode(r["return_script"].as_str().ok_or("return")?)?),
            LocalCancelFeePolicy {
                fee_sat: fee,
                max_fee_sat: cap,
                min_fee_increment_sat: step,
            },
            |intent, request| {
                let defaults = vec![key; intent.prevouts.len()];
                purity_swap::sign_funding_cancel(
                    intent,
                    request,
                    input_keys.as_ref().unwrap_or(&defaults),
                )
            },
        )?;
        println!("{}", json!({"txid":txid.to_string(),"ordinary":true}));
        return Ok(());
    }
    if r["operation"] == "prepare" {
        let script =
            ScriptBuf::from_bytes(hex::decode(r["return_script"].as_str().ok_or("return")?)?);
        let policy = LocalCancelFeePolicy {
            fee_sat: fee,
            max_fee_sat: cap,
            min_fee_increment_sat: step,
        };
        let review = match if replacement {
            prepare_regtest_emergency_funding_cancel_with_replacement(
                &journal, trade, &assets, &backend, policy,
            )
        } else {
            prepare_regtest_emergency_funding_cancel(
                &journal, trade, &assets, &backend, script, policy,
            )
        } {
            Ok(review) => review,
            Err(_) => {
                println!("{}", json!({"status":"review_rejected","signer_calls":0}));
                return Ok(());
            }
        };
        let calls = Cell::new(0);
        let mut key = [0; 32];
        key[31] = if mode == "wrong_key" {
            99
        } else if profile.id() == base.id() {
            10
        } else {
            20
        };
        let approve = |_: &purity_swap_runtime::EmergencyFundingCancelReview| {
            mutate("approval").is_ok() && mode != "deny"
        };
        let signer = |intent: &purity_swap::CancelIntent<'_>,
                      request: &purity_swap::CancelSignRequest| {
            calls.set(calls.get() + 1);
            mutate("sign").map_err(|_| purity_swap::Error::Risk)?;
            let defaults = vec![key; intent.prevouts.len()];
            let keys = if mode == "wrong_key" {
                &defaults
            } else {
                input_keys.as_ref().unwrap_or(&defaults)
            };
            purity_swap::sign_funding_cancel(intent, request, keys)
        };
        let result = if replacement {
            stage_regtest_emergency_funding_cancel_with_replacement(
                &mut journal,
                trade,
                &assets,
                &backend,
                &review,
                approve,
                signer,
            )
        } else {
            stage_regtest_emergency_funding_cancel(
                &mut journal,
                trade,
                &assets,
                &backend,
                &review,
                approve,
                signer,
            )
        };
        if mode.ends_with("_writer") {
            journal =
                Journal::open_guarded(path, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
        }
        let (_, after) = journal.load(trade)?.ok_or("after")?;
        let (status, txid) = match result {
            Ok(Some(txid)) => ("staged", Some(txid.to_string())),
            Ok(None) => ("not_approved", None),
            Err(_) => ("rejected", None),
        };
        let mut preserved = after.clone();
        if status == "staged" {
            for field in [
                "funding_cancel_requested",
                "funding_cancel_record",
                "funding_cancel",
                "emergency_funding_cancel",
                "funding_cancel_replacements",
                "emergency_funding_cancel_replacements",
            ] {
                match state.get(field) {
                    Some(value) => preserved[field] = value.clone(),
                    None => {
                        preserved
                            .as_object_mut()
                            .ok_or("state object")?
                            .remove(field);
                    }
                }
            }
        }
        println!(
            "{}",
            json!({"status":status,"txid":txid,"review":review,"signer_calls":calls.get(),"recovery_only":after["recovery_only"],"pending":journal.pending(trade)?.len(),"state_preserved":preserved==state})
        );
        return Ok(());
    }
    if r["operation"] == "dispatch" {
        let approval = std::cell::RefCell::new(None);
        let policy = EmergencyFundingCancelDispatchPolicy {
            max_fee_sat: cap,
            min_fee_increment_sat: step,
        };
        let approve = |review: &Value| {
            *approval.borrow_mut() = Some(review.clone());
            mutate("approval").is_ok() && mode != "deny"
        };
        let result = if replacement {
            dispatch_regtest_emergency_funding_cancel_with_replacement(
                &mut journal,
                trade,
                &assets,
                &backend,
                policy,
                approve,
            )
        } else {
            dispatch_regtest_emergency_funding_cancel(
                &mut journal,
                trade,
                &assets,
                &backend,
                policy,
                approve,
            )
        };
        let result = match result {
            Ok(v) => serde_json::to_value(v)?,
            Err(_) => json!({"state":"rejected"}),
        };
        if mode.ends_with("_writer") {
            journal =
                Journal::open_guarded(path, &[42; 32], SqliteCheckpointStore::open(checkpoint)?)?;
        }
        let (_, after) = journal.load(trade)?.ok_or("after")?;
        println!(
            "{}",
            json!({"result":result,"approval":approval.into_inner(),"state_preserved":after==state,"recovery_only":after["recovery_only"],"pending":journal.pending(trade)?.len()})
        );
        return Ok(());
    }
    if r["operation"] == "tamper_replacement" {
        let (revision, mut proposed) = journal.load(trade)?.ok_or("trade")?;
        let records = proposed["emergency_funding_cancel_replacements"]
            .as_array_mut()
            .ok_or("reviews")?;
        let record = records.last_mut().ok_or("review")?;
        let field = r["field"].as_str().ok_or("field")?;
        if field == "valid_timestamp" {
            let at = purity_wire::uint(&record["body"]["reviewed_at_utc"])?;
            record["body"]["reviewed_at_utc"] = (at + 1).to_string().into();
            record["context"] = purity_wire::digest(
                "Purity/LocalEmergencyFundingCancelReplacement/v1",
                &record["body"],
            )?
            .into();
        } else {
            record["body"][field] = "tampered".into();
        }
        let rejected = journal.commit(trade, revision, &proposed, &[]).is_err();
        println!(
            "{}",
            json!({"rejected":rejected,"state_preserved":journal.load(trade)?.ok_or("trade")?.1==state})
        );
        return Ok(());
    }
    // Public fixtures can propose tampered copies, but the ordinary journal must reject them.
    if r["operation"] == "tamper" {
        let (revision, mut proposed) = journal.load(trade)?.ok_or("trade")?;
        let field = r["field"].as_str().ok_or("field")?;
        proposed["emergency_funding_cancel"]["body"][field] = "tampered".into();
        let rejected = journal.commit(trade, revision, &proposed, &[]).is_err();
        println!(
            "{}",
            json!({"rejected":rejected,"state_preserved":journal.load(trade)?.ok_or("after")?.1==state})
        );
        return Ok(());
    }
    Err("unknown fixture operation".into())
}
