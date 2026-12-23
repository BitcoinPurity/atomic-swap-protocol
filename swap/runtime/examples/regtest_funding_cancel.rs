// Public regtest fixture only: exercise journal-bound funding cancellation.
#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{
    consensus::deserialize,
    hashes::{sha256, Hash},
    secp256k1::{Secp256k1, SecretKey},
    Amount, PublicKey, ScriptBuf, Transaction, TxOut,
};
use purity_chain_backends::{
    BroadcastOutcome, ElectrumBackend, RegtestRuntimeProfile, TransactionPollState,
};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits, ValidatedLeg};
use purity_swap_runtime::{
    advance_regtest_funding_cancel_agent, advance_regtest_funding_recovery,
    advance_regtest_refund_recovery, begin_regtest_funding_cancel_after_abort,
    begin_regtest_funding_cancel_after_cutoff,
    dispatch_queued_regtest_funding_cancel_with_electrum,
    dispatch_queued_regtest_funding_cpfp_with_electrum, poll_durable_regtest_queued_cancels,
    queue_regtest_funding_cancel, queue_regtest_funding_cpfp, reconcile_queued_regtest_funding,
    reconcile_queued_regtest_funding_cpfp, record_peer_abort,
    run_regtest_funding_cancel_agent_loop, run_regtest_funding_cancel_loop,
    run_regtest_funding_reconcile_loop, run_regtest_funding_recovery_loop, stage_local_abort,
    CancelRefundRecoveryStatus, FundingCancelAgentStatus, FundingDispatchStatus, Journal,
    LocalCancelFeePolicy, LocalCancelFeeQuotePolicy, LocalCpfpDispatchPolicy, LocalCpfpFeePolicy,
    RecoveryCancelStatus, StageFundingError,
};

use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read, Write},
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

// These synthetic sends seed a competing transaction outside the trade journal.
fn submit_fixture_candidate(
    request: &Value,
    backend: &ElectrumBackend,
    signed: &Transaction,
) -> Result<&'static str, Box<dyn std::error::Error>> {
    let txid = signed.compute_txid();
    let wtxid = signed.compute_wtxid();
    if request.get("approved_txid").is_none() && request.get("approved_wtxid").is_none() {
        return Ok("awaiting_approval");
    }
    if request["approved_txid"] != txid.to_string()
        || request["approved_wtxid"] != wtxid.to_string()
    {
        return Err("approval does not match fixture candidate".into());
    }
    let attempt_path = Path::new(
        request["attempt_path"]
            .as_str()
            .ok_or("fixture attempt path required")?,
    );
    let script = &signed
        .output
        .first()
        .ok_or("fixture output missing")?
        .script_pubkey;
    let record = format!("{} {txid} {wtxid}\n", backend.bound_runtime_profile_id());
    let prior_attempt = match fs::read(attempt_path) {
        Ok(existing) if existing == record.as_bytes() => true,
        Ok(_) => return Err("attempt file belongs to a different fixture candidate".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    let observation = backend
        .observe_script_transaction(txid, script)
        .map_err(|error| format!("fixture Electrum observation: {error:?}"))?;
    match observation.state {
        TransactionPollState::Mempool(row)
        | TransactionPollState::Confirmed {
            observation: row, ..
        } => {
            if row.transaction != *signed {
                return Err("Electrum reported a different fixture witness".into());
            }
            return Ok("observed");
        }
        TransactionPollState::NotFound => {}
        TransactionPollState::Orphaned(_) => return Ok("broadcast_unknown"),
    }
    if prior_attempt {
        return Ok("broadcast_unknown");
    }
    match backend.broadcast_signed(signed, observation.path.tip_observation(), |id, witness| {
        if id != txid || witness != wtxid {
            return Err(purity_chain_backends::Error::Response);
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(attempt_path)
            .map_err(|_| purity_chain_backends::Error::Config)?;
        file.write_all(record.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(|_| purity_chain_backends::Error::Config)
    })? {
        BroadcastOutcome::Accepted { .. } => Ok("broadcast_accepted"),
        BroadcastOutcome::Unknown { .. } => Ok("broadcast_unknown"),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(1_000_000).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let events_json = match std::env::var("PURITY_REGTEST_EVENTS_PATH") {
        Ok(path) => fs::read_to_string(path)?,
        Err(_) => include_str!("../../../test-vectors/events.json").to_owned(),
    };
    let events: Value = serde_json::from_str(&events_json)?;
    let agreement_at = request["agreement_at_utc"]
        .as_u64()
        .ok_or("agreement time required")?;
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .map_err(|_| "invalid event")?
                .as_bytes(),
            purity_wire::VerifyTime {
                now: agreement_at,
                future_tolerance: 0,
            },
        )
        .map_err(|_| "invalid signed event")
    };
    let order = verify(0)?;
    let take = verify(1)?;
    let accept = verify(2)?;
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
    let trade_id = agreement.validated().trade_id();
    let electrum_backend = || -> Result<ElectrumBackend, Box<dyn std::error::Error>> {
        let data = &request["backend"];
        let profile = RegtestRuntimeProfile::parse(&fs::read(
            data["profile_path"]
                .as_str()
                .ok_or("Electrum profile required")?,
        )?)?;
        Ok(ElectrumBackend::from_runtime_profile(
            data["electrum_url"]
                .as_str()
                .ok_or("Electrum URL required")?,
            &profile,
        )?)
    };
    let fixture_leg = || -> Result<&ValidatedLeg, Box<dyn std::error::Error>> {
        match request["leg"].as_str() {
            Some("first") => Ok(agreement.validated().first()),
            Some("second") => Ok(agreement.validated().second()),
            _ => Err("invalid fixture leg".into()),
        }
    };
    // A package child must not take over the signer's live journal writer.
    if request["operation"] == "cancel_child" || request["operation"] == "owned_payout_child" {
        let leg = fixture_leg()?;
        let backend = electrum_backend()?;
        if backend.bound_runtime_profile_id() != leg.chain_profile {
            return Err("Electrum profile does not match the fixture leg".into());
        }
        let secp = Secp256k1::new();
        let mut key = [0u8; 32];
        key[31] = if request["operation"] == "owned_payout_child" {
            (1..=64u8)
                .find(|scalar| {
                    let mut candidate = [0u8; 32];
                    candidate[31] = *scalar;
                    let pubkey = PublicKey::new(
                        SecretKey::from_slice(&candidate).unwrap().public_key(&secp),
                    );
                    leg.payout_script == ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().unwrap())
                })
                .ok_or("public payout key not found")?
        } else if request["leg"] == "first" {
            10
        } else {
            20
        };
        let secret = SecretKey::from_slice(&key)?;
        let pubkey = PublicKey::new(secret.public_key(&secp));
        let script = ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash()?);
        let parent_id = request["cancel_txid"]
            .as_str()
            .ok_or("parent txid required")?
            .parse()?;
        let observation = backend
            .observe_script_transaction(parent_id, &script)
            .map_err(|error| format!("parent Electrum observation: {error:?}"))?;
        let funding = match observation.state {
            TransactionPollState::Mempool(row)
            | TransactionPollState::Confirmed {
                observation: row, ..
            } => row.transaction,
            _ => return Err("Electrum does not report the exact fixture parent".into()),
        };
        let [parent_output] = funding.output.as_slice() else {
            return Err("fixture parent must have one output".into());
        };
        let fee = request["child_fee_sat"]
            .as_u64()
            .ok_or("child fee required")?;
        let amount = parent_output
            .value
            .to_sat()
            .checked_sub(fee)
            .ok_or("child exceeds output")?;
        if funding.compute_txid() != parent_id
            || parent_output.script_pubkey != script
            || amount < 546
        {
            return Err("public cancel child ownership/amount mismatch".into());
        }
        let mut child = Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time: bitcoin::absolute::LockTime::ZERO,
            input: vec![bitcoin::TxIn {
                previous_output: bitcoin::OutPoint::new(funding.compute_txid(), 0),
                script_sig: ScriptBuf::new(),
                sequence: bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: bitcoin::Witness::new(),
            }],
            output: vec![TxOut {
                value: Amount::from_sat(amount),
                script_pubkey: funding.output[0].script_pubkey.clone(),
            }],
        };
        let sighash = bitcoin::sighash::SighashCache::new(&child).p2wpkh_signature_hash(
            0,
            &funding.output[0].script_pubkey,
            funding.output[0].value,
            bitcoin::sighash::EcdsaSighashType::All,
        )?;
        let signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(sighash.to_byte_array()),
            &secret,
        ));
        child.input[0].witness =
            bitcoin::Witness::from_slice(&[signature.to_vec(), pubkey.to_bytes()]);
        let status = submit_fixture_candidate(&request, &backend, &child)?;
        println!(
            "{}",
            json!({"status":status,"txid":child.compute_txid(),"wtxid":child.compute_wtxid(),"fee_sat":fee})
        );
        return Ok(());
    }
    let journal_path = request["journal_path"]
        .as_str()
        .ok_or("journal path required")?;
    if request["operation"] == "inspect_read_only" {
        let state =
            Journal::inspect_trade_read_only(Path::new(journal_path), &[42u8; 32], trade_id)?
                .ok_or("journal missing")?;
        println!(
            "{}",
            json!({"watch_reorg_pending":{"first":state.risk_first,"second":state.risk_second},
                   "settlement_observation_fault":{"first":state.settlement_fault_first,"second":state.settlement_fault_second},
                   "secret_recorded":state.secret_recorded})
        );
        return Ok(());
    }
    let mut journal = fixture_journal::open(&request, Path::new(journal_path), false)?;
    let (revision, _) = journal.load(trade_id)?.ok_or("journal missing")?;
    if request["operation"] == "begin" {
        let next = begin_regtest_funding_cancel_after_cutoff(
            &mut journal,
            &agreement,
            revision,
            request["observed_at_utc"].as_u64().ok_or("time required")?,
        )?;
        println!("{}", json!({"revision":next}));
        return Ok(());
    }
    if request["operation"] == "begin_after_abort" {
        let next = begin_regtest_funding_cancel_after_abort(&mut journal, &agreement, revision)?;
        println!("{}", json!({"revision":next}));
        return Ok(());
    }
    if request["operation"] == "stage_abort" || request["operation"] == "stage_peer_abort" {
        let local = request["operation"] == "stage_abort";
        let (own_first, phase) = match request["leg"].as_str() {
            Some("first") => (true, "WAIT_INITIATOR_CONFIRMATIONS"),
            Some("second") => (false, "WAIT_PARTICIPANT_CONFIRMATIONS"),
            _ => return Err("invalid leg".into()),
        };
        let maker_initiates =
            events[2]["event"]["payload"]["settlement"]["initiator_party"] == "maker";
        let maker_author = (own_first == maker_initiates) == local;
        let now_utc = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        let mut body = events[9]["event"].clone();
        body.as_object_mut().ok_or("abort body")?.remove("event_id");
        body.as_object_mut()
            .ok_or("abort body")?
            .remove("signature");
        body["author_pubkey"] =
            events[if maker_author { 0 } else { 1 }]["event"]["author_pubkey"].clone();
        body["payload"]["phase"] = phase.into();
        body["payload"]["reason_code"] = "USER_ABORT".into();
        let mut key = [0u8; 32];
        key[31] = if maker_author { 1 } else { 2 };
        let abort = purity_wire::sign(
            body,
            &key,
            &[0u8; 32],
            purity_wire::VerifyTime {
                now: now_utc,
                future_tolerance: 0,
            },
        )?;
        if local {
            stage_local_abort(&mut journal, &agreement, &abort, now_utc)?;
        } else {
            record_peer_abort(&mut journal, &agreement, &abort, now_utc)?;
        }
        let (revision, _) = journal.load(trade_id)?.ok_or("journal missing")?;
        let mut result = json!({"abort_id":abort.id(),"revision":revision,"phase":phase,"reason_code":"USER_ABORT"});
        if request["include_event"] == true {
            result["event"] = abort.value().clone();
        }
        println!("{result}");
        return Ok(());
    }
    if request["operation"] == "inspect" {
        let (_, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let pending_cancel_txids = journal
            .pending(trade_id)?
            .iter()
            .filter(|action| action.payload["type"] == "BROADCAST_CANCEL")
            .filter_map(|action| action.payload["txid"].as_str().map(str::to_owned))
            .collect::<Vec<_>>();
        let pending_funding_txids = match state["frozen_funding"]["txid"].as_str() {
            Some(txid) if journal.has_unacked_action(trade_id, &format!("funding:{txid}"))? => {
                vec![txid.to_owned()]
            }
            _ => Vec::new(),
        };
        println!(
            "{}",
            json!({"original_confirmation":state["funding_cancel_original_confirmed"],"funding_confirmation":state["funding_confirmation"],"cancel_candidate_txid":state["funding_cancel"]["txid"],"cancel_confirmed_blocks":state["funding_cancel_confirmed_blocks"],"cpfp_confirmed_blocks":state["funding_cpfp_confirmed_blocks"],"watch_reorg_pending":state["watch_reorg_pending"],"pending_cancel":!pending_cancel_txids.is_empty(),"pending_cancel_txids":pending_cancel_txids,"frozen_funding_txid":state["frozen_funding"]["txid"],"pending_funding_txids":pending_funding_txids,"funding_cancel_record":state["funding_cancel_record"],"local_abort_event_id":state["local_abort_event_id"],"peer_abort_event_id":state["peer_abort_event_id"]})
        );
        return Ok(());
    }
    if request["operation"] == "probe_superseded_cancel" {
        let (_, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let old_txid = state["funding_cancel"]["txid"]
            .as_str()
            .ok_or("first cancel missing")?;
        let sent =
            journal.with_pending_action(trade_id, &format!("cancel:{old_txid}"), |_| true)?;
        println!("{}", json!({"old_action_sendable":sent.is_some()}));
        return Ok(());
    }
    if request["operation"] == "probe_cancel_replacement_journal" {
        let (revision, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let mut fee_tamper = state.clone();
        fee_tamper["funding_cancel_replacements"][0]["fee_sat"] = "1".into();
        let invalid_fee_rejected = journal
            .commit(trade_id, revision, &fee_tamper, &[])
            .is_err();
        let mut rollback = state;
        rollback["funding_cancel_replacements"] = json!([]);
        let rollback_rejected = journal.commit(trade_id, revision, &rollback, &[]).is_err();
        println!(
            "{}",
            json!({"invalid_fee_rejected":invalid_fee_rejected,"rollback_rejected":rollback_rejected})
        );
        return Ok(());
    }
    if request["operation"] == "probe_cancel_confirmation_journal" {
        let (revision, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let old_txid = state["funding_cancel"]["txid"]
            .as_str()
            .ok_or("first cancel missing")?
            .to_owned();
        let mut changed = state.clone();
        changed["funding_cancel_confirmed_blocks"][&old_txid] = "11".repeat(32).into();
        let changed_block_rejected = journal.commit(trade_id, revision, &changed, &[]).is_err();
        let mut removed = state;
        removed
            .as_object_mut()
            .ok_or("invalid state")?
            .remove("funding_cancel_confirmed_blocks");
        let removed_history_rejected = journal.commit(trade_id, revision, &removed, &[]).is_err();
        println!(
            "{}",
            json!({"changed_block_rejected":changed_block_rejected,"removed_history_rejected":removed_history_rejected})
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some("reconcile_funding" | "monitor_funding")
    ) {
        let backend = electrum_backend()?;
        if request["operation"] == "reconcile_funding" {
            let status = reconcile_queued_regtest_funding(&mut journal, &agreement, &backend)?;
            println!("{}", json!({"status":status}));
            return Ok(());
        }
        let mut polls = 0;
        run_regtest_funding_reconcile_loop(
            &mut journal,
            &agreement,
            &backend,
            Duration::from_millis(50),
            |result| {
                polls += 1;
                if let Ok(status) = result {
                    println!("{}", json!({"status":status}));
                    io::stdout().flush().expect("fixture stdout");
                    matches!(status, FundingDispatchStatus::Confirmed) || polls == 100
                } else {
                    polls == 100
                }
            },
        )?;
        return Ok(());
    }
    if request["operation"] == "prepare_cpfp_with_quote"
        || request["operation"] == "reprice_cpfp_with_quote"
    {
        let backend = electrum_backend()?;
        let mut key = [0u8; 32];
        key[31] = if request["leg"] == "first" { 10 } else { 20 };
        let public = PublicKey::new(SecretKey::from_slice(&key)?.public_key(&Secp256k1::new()));
        let policy: purity_swap_runtime::LocalCpfpFeeQuotePolicy =
            serde_json::from_value(request["quote_policy"].clone())?;
        let mut calls = 0;
        let signer = |intent: &purity_swap::CpfpIntent<'_>,
                      sign_request: &purity_swap::CpfpSignRequest| {
            calls += 1;
            if request["panic_on_signer"] == true {
                panic!("CPFP must not sign");
            }
            if request["reject_on_signer"] == true {
                return Err(purity_swap::Error::Contract);
            }
            assert!(sign_request
                .unsigned_tx
                .input
                .iter()
                .all(|input| input.witness.is_empty()));
            let mut signing_key = key;
            if request["wrong_key"] == true {
                signing_key[31] += 1;
            }
            let mut signature = purity_swap::sign_cpfp(intent, sign_request, &signing_key)?;
            if request["wrong_signature"] == true {
                signature.signature = Secp256k1::new().sign_ecdsa(
                    &bitcoin::secp256k1::Message::from_digest([1; 32]),
                    &SecretKey::from_slice(&key).expect("public CPFP fixture key"),
                );
            }
            if let Some(marker) = request["signer_funding_confirm_marker"].as_str() {
                fs::write(marker, intent.funding.compute_txid().to_string())
                    .map_err(|_| purity_swap::Error::Contract)?;
                let release = request["signer_release"]
                    .as_str()
                    .ok_or(purity_swap::Error::Contract)?;
                let until = std::time::Instant::now() + Duration::from_secs(60);
                while !Path::new(release).exists() {
                    if std::time::Instant::now() >= until {
                        return Err(purity_swap::Error::Risk);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            Ok(signature)
        };
        let result = if request["operation"] == "reprice_cpfp_with_quote" {
            purity_swap_runtime::reprice_recovered_regtest_cpfp_with_quote(
                &mut journal,
                &agreement,
                &backend,
                &public,
                policy,
                signer,
            )
        } else {
            purity_swap_runtime::advance_recovered_regtest_cpfp_with_quote(
                &mut journal,
                &agreement,
                &backend,
                &public,
                policy,
                signer,
            )
        };
        if matches!(
            result,
            Ok(purity_swap_runtime::FundingCpfpPreparationStatus::Queued(_))
        ) && request["crash_after_cpfp_queue"] == true
        {
            std::process::exit(89);
        }
        let (_, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let candidate = state["funding_cpfp_attempts"]
            .as_array()
            .and_then(|attempts| attempts.last());
        let (status, error) = match result {
            Ok(status) => (serde_json::to_value(status)?, Value::Null),
            Err(error) => (Value::Null, format!("{error:?}").into()),
        };
        let own_leg = if request["leg"] == "first" {
            "first"
        } else {
            "second"
        };
        println!(
            "{}",
            json!({"status":status,"error":error,"signer_calls":calls,
            "candidate_txid":candidate.map(|value|&value["txid"]),"fee_sat":candidate.map(|value|&value["fee_sat"]),
            "candidate_count":state["funding_cpfp_attempts"].as_array().map_or(0,Vec::len),
            "pending_cpfp":journal.pending(trade_id)?.iter().filter(|action|action.payload["type"]=="BROADCAST_CPFP").count(),
            "funding_confirmation":state["funding_confirmation"],"own_reorg_pending":state["watch_reorg_pending"][own_leg]==true})
        );
        return Ok(());
    }
    if request["operation"] == "observe_cpfp_recovery" || request["operation"] == "observe_cpfp" {
        let backend = electrum_backend()?;
        let mut recovered = if request["operation"] == "observe_cpfp_recovery" {
            let backup = journal.export_recovery(trade_id, &[59u8; 32])?;
            let mut recovered = Journal::memory()?;
            recovered.import_recovery(&backup, &[59u8; 32])?;
            recovered
        } else {
            journal
        };
        let status = reconcile_queued_regtest_funding_cpfp(&mut recovered, &agreement, &backend)?;
        let (_, state) = recovered.load(trade_id)?.ok_or("recovery state missing")?;
        println!(
            "{}",
            json!({
                "status":status,
                "recovery_only":state["recovery_only"],
                "pending_actions":recovered.pending(trade_id)?.len(),
                "cpfp_confirmed_blocks":state["funding_cpfp_confirmed_blocks"],
                "watch_reorg_pending":state["watch_reorg_pending"],
            })
        );
        return Ok(());
    }
    if request["operation"] == "dispatch_cpfp_checkpoint"
        || request["operation"] == "run_cpfp_checkpoint_loop"
    {
        let backend = electrum_backend()?;
        let policy = LocalCpfpDispatchPolicy {
            max_fee_sat: 20_000,
            min_fee_increment_sat: 500,
        };
        let mut cycles = Vec::new();
        let result = if request["operation"] == "run_cpfp_checkpoint_loop" {
            purity_swap_runtime::run_regtest_funding_cpfp_loop(
                &mut journal,
                &agreement,
                &backend,
                policy,
                Duration::from_millis(1),
                |result| {
                    cycles.push(match result {
                        Ok(status) => json!(status),
                        Err(_) => json!("error"),
                    });
                    cycles.len() >= 2
                },
            )
        } else {
            dispatch_queued_regtest_funding_cpfp_with_electrum(
                &mut journal,
                &agreement,
                &backend,
                policy,
                |review| {
                    request["approved_txid"] == review.txid.to_string()
                        && request["approved_wtxid"] == review.wtxid.to_string()
                },
            )
        };
        let (status, error) = match result {
            Ok(status) => (Some(status), None),
            Err(error) => (None, Some(format!("{error:?}"))),
        };
        println!("{}", json!({"status":status,"error":error,"cycles":cycles}));
        return Ok(());
    }
    if request["operation"] == "probe_cpfp_after_cancel" {
        let (_, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        if state["funding_cancel_requested"] != true {
            return Err("funding cancellation not requested".into());
        }
        let txid = state["funding_cpfp_attempts"][0]["txid"]
            .as_str()
            .ok_or("CPFP txid missing")?;
        let action_id = format!("cpfp:{txid}");
        let retained = journal.has_unacked_action(trade_id, &action_id)?;
        let sendable = journal
            .pending(trade_id)?
            .iter()
            .any(|action| action.id == action_id);
        let callback_blocked = journal
            .with_pending_action(trade_id, &action_id, |_| true)?
            .is_none();
        let backend = electrum_backend()?;
        let status = dispatch_queued_regtest_funding_cpfp_with_electrum(
            &mut journal,
            &agreement,
            &backend,
            LocalCpfpDispatchPolicy {
                max_fee_sat: 6_000,
                min_fee_increment_sat: 500,
            },
            |_| false,
        )?;
        println!(
            "{}",
            json!({"retained":retained,"sendable":sendable,"callback_blocked":callback_blocked,"status":status})
        );
        return Ok(());
    }
    if request["operation"] == "prepare_cancel_with_quote"
        || request["operation"] == "reprice_cancel_with_quote"
    {
        let backend = electrum_backend()?;
        let own_first = match request["leg"].as_str() {
            Some("first") => true,
            Some("second") => false,
            _ => return Err("leg required".into()),
        };
        let mut key = [0u8; 32];
        key[31] = if own_first { 10 } else { 20 };
        let pubkey = PublicKey::new(SecretKey::from_slice(&key)?.public_key(&Secp256k1::new()));
        let return_script = ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash()?);
        let policy: LocalCancelFeeQuotePolicy =
            serde_json::from_value(request["quote_policy"].clone())?;
        let mut signer_calls = 0;
        let signer = |intent: &purity_swap::CancelIntent<'_>,
                      sign_request: &purity_swap::CancelSignRequest| {
            signer_calls += 1;
            if request["reject_on_signer"] == true {
                return Err(purity_swap::Error::Contract);
            }
            assert!(sign_request
                .unsigned_tx
                .input
                .iter()
                .all(|input| input.witness.is_empty()));
            if request["panic_on_signer"] == true {
                panic!("existing candidate must not sign again");
            }
            let mut signing_key = key;
            if request["wrong_key"] == true {
                signing_key[31] += 1;
            }
            let mut signatures =
                purity_swap::sign_funding_cancel(intent, sign_request, &[signing_key])?;
            if request["wrong_signature"] == true {
                for signature in &mut signatures {
                    signature.signature = Secp256k1::new().sign_ecdsa(
                        &bitcoin::secp256k1::Message::from_digest([1; 32]),
                        &SecretKey::from_slice(&key).expect("public cancellation fixture key"),
                    );
                }
            }
            if let Some(marker) = request["signer_funding_confirm_marker"].as_str() {
                fs::write(marker, intent.funding.compute_txid().to_string())
                    .map_err(|_| purity_swap::Error::Contract)?;
                let release = request["signer_release"]
                    .as_str()
                    .ok_or(purity_swap::Error::Contract)?;
                let until = std::time::Instant::now() + Duration::from_secs(60);
                while !Path::new(release).exists() {
                    if std::time::Instant::now() >= until {
                        return Err(purity_swap::Error::Risk);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            Ok(signatures)
        };
        let result = if request["operation"] == "reprice_cancel_with_quote" {
            purity_swap_runtime::reprice_recovered_regtest_cancel_with_quote(
                &mut journal,
                &agreement,
                &backend,
                return_script,
                policy,
                signer,
            )
        } else {
            purity_swap_runtime::advance_recovered_regtest_cancel_with_quote(
                &mut journal,
                &agreement,
                &backend,
                return_script,
                policy,
                signer,
            )
        };
        if matches!(&result, Ok(FundingCancelAgentStatus::Queued(_)))
            && request["crash_after_cancel_queue"] == true
        {
            std::process::exit(89);
        }
        let (_, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let (status, error) = match result {
            Ok(status) => (Some(status), None),
            Err(error) => (None, Some(format!("{error:?}"))),
        };
        println!(
            "{}",
            json!({"status":status,"error":error,"signer_calls":signer_calls,
            "candidate_present":state.get("funding_cancel").is_some(),
            "candidate_txid":state["funding_cancel"]["txid"],
            "latest_candidate_txid":state["funding_cancel_replacements"].as_array().and_then(|items|items.last()).unwrap_or(&state["funding_cancel"])["txid"],
            "replacement_count":state["funding_cancel_replacements"].as_array().map_or(0,Vec::len),
            "pending_cancel":journal.pending(trade_id)?.iter().any(|action| action.payload["type"] == "BROADCAST_CANCEL"),
            "own_reorg_pending":state["watch_reorg_pending"][if own_first { "first" } else { "second" }] == true,
            "secret_exposure_possible":state["secret_exposure_possible"] == true})
        );
        return Ok(());
    }
    if let Some(
        operation @ ("queue"
        | "agent_step"
        | "agent_quote_step"
        | "agent_reprice_step"
        | "agent_combined_reprice_step"),
    ) = request["operation"].as_str()
    {
        let backend = electrum_backend()?;
        let own_profile = match request["leg"].as_str() {
            Some("first") => &agreement.validated().first().chain_profile,
            Some("second") => &agreement.validated().second().chain_profile,
            _ => return Err("invalid leg".into()),
        };
        let mut key = [0u8; 32];
        key[31] = if own_profile
            == context["base_chain_profile"]
                .as_str()
                .ok_or("base profile")?
        {
            10
        } else {
            20
        };
        let pubkey = PublicKey::new(SecretKey::from_slice(&key)?.public_key(&Secp256k1::new()));
        let script = ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash()?);
        let fixed = LocalCancelFeePolicy {
            fee_sat: request["fee_sat"].as_u64().unwrap_or(3_000),
            max_fee_sat: request["max_fee_sat"].as_u64().unwrap_or(5_000),
            min_fee_increment_sat: request["min_fee_increment_sat"].as_u64().unwrap_or(1_000),
        };
        if operation == "queue" {
            let txid = queue_regtest_funding_cancel(
                &mut journal,
                &agreement,
                revision,
                &backend,
                script,
                &[key],
                fixed,
            )?;
            let pending_cancel = journal.pending(trade_id)?.iter().any(|action| {
                action.id == format!("cancel:{txid}")
                    && action.payload["type"] == "BROADCAST_CANCEL"
            });
            println!("{}", json!({"txid":txid,"pending_cancel":pending_cancel}));
            return Ok(());
        }
        let status = if operation == "agent_step" {
            advance_regtest_funding_cancel_agent(
                &mut journal,
                &agreement,
                &backend,
                |journal, revision| {
                    queue_regtest_funding_cancel(
                        journal,
                        &agreement,
                        revision,
                        &backend,
                        script,
                        &[key],
                        fixed,
                    )
                },
            )?
        } else {
            if request["fee_sat"].as_u64().is_some() {
                return Err(StageFundingError::State.into());
            }
            let quote = LocalCancelFeeQuotePolicy {
                target_blocks: u32::try_from(
                    request["fee_target_blocks"]
                        .as_u64()
                        .ok_or("fee target required")?,
                )?,
                max_fee_sat: request["max_fee_sat"].as_u64().ok_or("fee cap required")?,
                min_fee_increment_sat: fixed.min_fee_increment_sat,
                min_net_amount_sat: request["min_net_amount_sat"].as_u64().unwrap_or(546),
                max_quote_age_seconds: 30,
            };
            let signer = |intent: &purity_swap::CancelIntent<'_>,
                          sign_request: &purity_swap::CancelSignRequest| {
                if request["panic_on_prepare_replacement"] == true {
                    panic!("queued replacement must not be signed again");
                }
                purity_swap::sign_funding_cancel(intent, sign_request, &[key])
            };
            if operation == "agent_quote_step" {
                purity_swap_runtime::advance_recovered_regtest_cancel_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    script,
                    quote,
                    signer,
                )?
            } else {
                purity_swap_runtime::reprice_recovered_regtest_cancel_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    script,
                    quote,
                    signer,
                )?
            }
        };
        let txid = match status {
            FundingCancelAgentStatus::Queued(txid) => Some(txid),
            _ => None,
        };
        if request["crash_after_reprice_queue"] == true && txid.is_some() {
            std::process::exit(90);
        }
        let status = if operation == "agent_combined_reprice_step" {
            use purity_swap_runtime::{FundingCancelDispatchStatus, FundingRecoveryStatus};
            if status
                == FundingCancelAgentStatus::Recovery(FundingRecoveryStatus::Cancel(
                    FundingCancelDispatchStatus::OriginalConfirmedNeedsRefund,
                ))
            {
                let refund = advance_regtest_refund_recovery(
                    &mut journal,
                    &agreement,
                    &backend,
                    None,
                    |_, _| {
                        if request["panic_on_prepare_refund"] == true {
                            panic!("spent HTLC must not invoke refund signer");
                        }
                        Err(StageFundingError::State)
                    },
                )?;
                json!(CancelRefundRecoveryStatus::Refund(refund))
            } else {
                json!(CancelRefundRecoveryStatus::Cancellation(status))
            }
        } else {
            json!(status)
        };
        let (revision, _) = journal.load(trade_id)?.ok_or("journal missing")?;
        let pending_cancel = journal
            .pending(trade_id)?
            .iter()
            .any(|action| action.payload["type"] == "BROADCAST_CANCEL");
        println!(
            "{}",
            json!({"status":status,"revision":revision,"txid":txid,"pending_cancel":pending_cancel})
        );
        return Ok(());
    }
    if request["operation"] == "recover_once" {
        let backend = electrum_backend()?;
        let status = advance_regtest_funding_recovery(&mut journal, &agreement, &backend)?;
        println!("{}", json!({"status":status}));
        return Ok(());
    }
    if request["operation"] == "recover_twice" {
        let backend = electrum_backend()?;
        let mut statuses = Vec::new();
        run_regtest_funding_recovery_loop(
            &mut journal,
            &agreement,
            &backend,
            Duration::from_millis(50),
            |result| {
                if let Ok(status) = result {
                    statuses.push(json!(status));
                }
                statuses.len() == 2
            },
        )?;
        println!("{}", json!({"statuses":statuses}));
        return Ok(());
    }
    if let Some(
        operation @ ("dispatch"
        | "observe_cancel"
        | "crash_after_cancel_broadcast"
        | "crash_after_cancel_replacement_broadcast"),
    ) = request["operation"].as_str()
    {
        let backend = electrum_backend()?;
        let status = if operation == "observe_cancel" {
            purity_swap_runtime::reconcile_queued_regtest_funding_cancel(
                &mut journal,
                &agreement,
                &backend,
            )?
        } else {
            dispatch_queued_regtest_funding_cancel_with_electrum(
                &mut journal,
                &agreement,
                &backend,
                |review| {
                    request["approved_txid"] == review.txid.to_string()
                        && request["approved_wtxid"] == review.wtxid.to_string()
                },
            )?
        };
        if operation.starts_with("crash_after_cancel") {
            if status == purity_swap_runtime::FundingCancelDispatchStatus::BroadcastAccepted {
                std::process::exit(82);
            }
            return Err("cancel broadcast was not accepted".into());
        }
        let pending_cancel = journal
            .pending(trade_id)?
            .iter()
            .any(|action| action.payload["type"] == "BROADCAST_CANCEL");
        println!(
            "{}",
            json!({"status":status,"pending_cancel":pending_cancel})
        );
        return Ok(());
    }
    if request["operation"] == "durable_dispatch" {
        let backend = electrum_backend()?;
        let outcomes =
            poll_durable_regtest_queued_cancels(&mut journal, &limits, [&backend, &backend])?;
        let outcome = outcomes
            .into_iter()
            .find(|item| item.trade_id == trade_id)
            .ok_or("durable trade missing")?;
        let status = match outcome.status {
            RecoveryCancelStatus::Dispatched(Ok(status)) => status,
            RecoveryCancelStatus::Dispatched(Err(error)) => return Err(error.into()),
            _ => return Err("durable cancel was not dispatched".into()),
        };
        println!("{}", json!({"status":status}));
        return Ok(());
    }
    if request["operation"] == "monitor_twice" {
        let backend = electrum_backend()?;
        let mut statuses = Vec::new();
        let mut polls = 0;
        run_regtest_funding_cancel_loop(
            &mut journal,
            &agreement,
            &backend,
            Duration::from_millis(50),
            |result| {
                polls += 1;
                if let Ok(status) = result {
                    statuses.push(json!(status));
                }
                polls == 2
            },
        )?;
        println!("{}", json!({"statuses":statuses}));
        return Ok(());
    }
    if request["operation"] == "agent_monitor_twice" {
        let backend = electrum_backend()?;
        let mut statuses = Vec::new();
        run_regtest_funding_cancel_agent_loop(
            &mut journal,
            &agreement,
            &backend,
            Duration::from_millis(50),
            |_, _| panic!("queued cancellation must not be signed again"),
            |result| {
                if let Ok(status) = result {
                    statuses.push(json!(status));
                }
                statuses.len() == 2
            },
        )?;
        println!("{}", json!({"statuses":statuses}));
        return Ok(());
    }
    if request["operation"] == "refund_probe_direct" {
        let backend = electrum_backend()?;
        let status =
            advance_regtest_refund_recovery(&mut journal, &agreement, &backend, None, |_, _| {
                panic!("spent HTLC must not invoke refund signer")
            })?;
        println!("{}", json!({"status":status}));
        return Ok(());
    }
    if request["operation"] == "mark_public_secret_fixture" {
        if request["leg"] != "second" {
            return Err("Participant leg required".into());
        }
        let (revision, mut state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let raw = hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or("frozen funding required")?,
        )?;
        let funding: Transaction = deserialize(&raw)?;
        let vout = funding
            .output
            .iter()
            .position(|output| {
                output.script_pubkey == agreement.validated().second().htlc.script_pubkey()
            })
            .ok_or("second HTLC output missing")?;
        let secret = [7u8; 32];
        let hash = sha256::Hash::hash(&secret).to_string();
        if events[2]["event"]["payload"]["settlement"]["secret_hash"] != hash {
            return Err("public fixture secret differs from signed agreement".into());
        }
        state["observed_secret"] = json!({
            "agreement_id":agreement.validated().agreement_id(),
            "second_outpoint":format!("{}:{vout}", funding.compute_txid()),
            "spending_txid":"11".repeat(32),
            "secret_hex":hex::encode(secret),
            "secret_hash":hash,
            "observed_tip":request["observed_tip"].as_str().ok_or("tip required")?,
            "location":"mempool",
        });
        if state["funding_cancel"].is_object()
            || state["refund_attempts"]
                .as_array()
                .is_some_and(|attempts| !attempts.is_empty())
        {
            state["watch_reorg_pending"]["second"] = true.into();
        }
        let next = journal.commit(trade_id, revision, &state, &[])?;
        println!("{}", json!({"revision":next}));
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some("broadcast_original_cancel_fixture" | "prime_cpfp")
    ) {
        let (_, initial) = journal.load(trade_id)?.ok_or("journal missing")?;
        let owner_leg = match initial["ready_event"]["payload"]["sender_role"].as_str() {
            Some("Initiator") => "first",
            Some("Participant") => "second",
            _ => return Err("fixture journal funding leg missing".into()),
        };
        if request["leg"] != owner_leg {
            return Err("fixture leg does not match the journal funding leg".into());
        }
        let backend = electrum_backend()?;
        if backend.bound_runtime_profile_id() != fixture_leg()?.chain_profile {
            return Err("Electrum profile does not match the fixture leg".into());
        }
        if request["operation"] == "prime_cpfp" && initial.get("funding_cpfp_attempts").is_none() {
            let mut key = [0u8; 32];
            key[31] = if request["leg"] == "first" { 10 } else { 20 };
            queue_regtest_funding_cpfp(
                &mut journal,
                trade_id,
                revision,
                &key,
                LocalCpfpFeePolicy {
                    fee_sat: 4_000,
                    max_fee_sat: 6_000,
                    min_net_amount: 546,
                    min_fee_increment_sat: 500,
                },
            )?;
        }
        let (_, state) = journal.load(trade_id)?.ok_or("journal missing")?;
        let candidate = if request["operation"] == "prime_cpfp" {
            &state["funding_cpfp_attempts"][0]
        } else {
            &state["funding_cancel"]
        };
        let raw = candidate["raw_hex"]
            .as_str()
            .ok_or("fixture candidate missing")?;
        let signed: Transaction = deserialize(&hex::decode(raw)?)?;
        if candidate["txid"] != signed.compute_txid().to_string() {
            return Err("fixture journal candidate identity mismatch".into());
        }
        drop(journal);
        let status = submit_fixture_candidate(&request, &backend, &signed)?;
        println!(
            "{}",
            json!({"status":status,"txid":signed.compute_txid(),"wtxid":signed.compute_wtxid()})
        );
        return Ok(());
    }
    Err("unknown operation".into())
}

#[cfg(test)]
#[path = "../tests/support/electrum.rs"]
mod electrum_test_support;

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{blockdata::constants::genesis_block, consensus::serialize, Network};
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
        thread,
    };

    #[test]
    fn lost_fixture_receipt_only_reconciles_the_retained_candidate() {
        let genesis = genesis_block(Network::Regtest).header;
        let tip = bitcoin::block::Header {
            prev_blockhash: genesis.block_hash(),
            nonce: 1,
            ..genesis
        };
        let profile =
            electrum_test_support::electrum_profile("purity", &tip.block_hash().to_string());
        let candidate = Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time: bitcoin::absolute::LockTime::ZERO,
            input: vec![bitcoin::TxIn {
                previous_output: bitcoin::OutPoint::new(bitcoin::Txid::from_byte_array([1; 32]), 0),
                witness: bitcoin::Witness::from_slice(&[vec![1u8]]),
                ..Default::default()
            }],
            output: vec![TxOut {
                value: Amount::from_sat(1000),
                script_pubkey: ScriptBuf::from_bytes(vec![0x51]),
            }],
        };
        let txid = candidate.compute_txid();
        let wtxid = candidate.compute_wtxid();
        let temp = tempfile::tempdir().unwrap();
        let attempt = temp.path().join("broadcast-attempt");
        let record = format!("{} {txid} {wtxid}\n", profile.id());
        let raw = hex::encode(serialize(&candidate));
        let headers = hex::encode([serialize(&genesis), serialize(&tip)].concat());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("tcp://{}", listener.local_addr().unwrap());
        let backend = ElectrumBackend::from_runtime_profile(&endpoint, &profile).unwrap();
        let offline = electrum_test_support::unavailable_electrum("purity", 1);
        assert_eq!(
            submit_fixture_candidate(&json!({}), &offline, &candidate).unwrap(),
            "awaiting_approval"
        );
        assert!(
            submit_fixture_candidate(&json!({"approved_txid":txid}), &offline, &candidate).is_err()
        );
        assert!(!attempt.exists());
        let request = json!({"approved_txid":txid,"approved_wtxid":wtxid,"attempt_path":attempt});
        let attempt_file = attempt.clone();
        let server = thread::spawn(move || {
            for phase in 0..4 {
                let (mut stream, _) = listener.accept().unwrap();
                for line in BufReader::new(stream.try_clone().unwrap()).lines() {
                    let call: Value = serde_json::from_str(&line.unwrap()).unwrap();
                    let reply = match call["method"].as_str().unwrap() {
                        "server.version" => json!(["test", "1.4"]),
                        "blockchain.headers.subscribe" => {
                            json!({"height":1,"hex":hex::encode(serialize(&tip))})
                        }
                        "blockchain.block.header" => {
                            assert_eq!(call["params"], json!([1]));
                            json!(hex::encode(serialize(&tip)))
                        }
                        "blockchain.block.headers" => {
                            assert_eq!(call["params"], json!([0, 2]));
                            json!({"count":2,"hex":headers})
                        }
                        "blockchain.scripthash.get_history" if phase == 3 => {
                            json!([{"tx_hash":txid,"height":0}])
                        }
                        "blockchain.scripthash.get_history" => json!([]),
                        "blockchain.transaction.get" if phase == 3 => {
                            assert_eq!(call["params"], json!([txid]));
                            json!(raw)
                        }
                        "blockchain.transaction.broadcast" => {
                            assert_eq!(phase, 1);
                            assert_eq!(call["params"], json!([raw]));
                            assert_eq!(fs::read_to_string(&attempt_file).unwrap(), record);
                            break;
                        }
                        method => panic!("unexpected Electrum operation {method}"),
                    };
                    writeln!(stream, "{}", json!({"id":call["id"],"result":reply})).unwrap();
                }
            }
        });
        assert_eq!(
            submit_fixture_candidate(&request, &backend, &candidate).unwrap(),
            "broadcast_unknown"
        );
        let mut different_witness = candidate.clone();
        different_witness.input[0].witness = bitcoin::Witness::from_slice(&[vec![2u8]]);
        let mut different_approval = request.clone();
        different_approval["approved_wtxid"] = json!(different_witness.compute_wtxid());
        assert_eq!(different_witness.compute_txid(), txid);
        assert!(
            submit_fixture_candidate(&different_approval, &backend, &different_witness)
                .unwrap_err()
                .to_string()
                .contains("different fixture candidate")
        );
        assert_eq!(
            submit_fixture_candidate(&request, &backend, &candidate).unwrap(),
            "broadcast_unknown"
        );
        assert_eq!(
            submit_fixture_candidate(&request, &backend, &candidate).unwrap(),
            "observed"
        );
        server.join().unwrap();
    }
}
