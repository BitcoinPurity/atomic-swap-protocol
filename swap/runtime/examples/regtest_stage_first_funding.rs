// Public regtest fixture only: stages the first signed funding from Electrum observations.
#[path = "common/dispatch_gate.rs"]
mod fixture_dispatch_gate;
#[path = "common/funding_inputs.rs"]
mod fixture_funding_inputs;
#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{
    consensus::deserialize,
    secp256k1::{Secp256k1, SecretKey},
    PublicKey, ScriptBuf, Transaction,
};
use purity_chain_backends::{
    ElectrumBackend, FundingInputPolicy, RegtestRuntimeProfile, RegtestScriptSource,
};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    bind_first_regtest_funding, dispatch_queued_regtest_funding_cpfp_with_electrum,
    dispatch_queued_regtest_funding_with_electrum, load_peer_second_funding_outpoint,
    queue_regtest_frozen_funding, queue_regtest_funding_cpfp,
    reconcile_peer_second_regtest_funding, reconcile_queued_regtest_funding,
    record_peer_second_funding_notice, run_regtest_funding_cpfp_loop,
    stage_first_regtest_funding_with_backends, Action, FirstFundingRequest, FundingDispatchStatus,
    FundingQueueStatus, LocalCpfpDispatchPolicy, LocalCpfpFeePolicy, LocalFundingQueuePolicy,
    LocalFundingRiskPolicy, OwnedFundingInput,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read},
    path::Path,
    time::Duration,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let operation = match std::env::args().nth(2).as_deref() {
        None => "stage",
        Some("--release") => "release",
        Some("--dispatch") => "dispatch",
        Some("--reconcile-funding") => "reconcile_funding",
        Some("--queue-cpfp") => "queue_cpfp",
        Some("--dispatch-cpfp") => "dispatch_cpfp",
        Some("--dispatch-cpfp-loop") => "dispatch_cpfp_loop",
        Some("--crash-after-broadcast") => "crash_after_broadcast",
        Some("--record-peer-notice") => "record_peer_notice",
        Some("--load-peer-notice") => "load_peer_notice",
        Some("--reconcile-peer-notice") => "reconcile_peer_notice",
        _ => return Err("unsupported fixture operation".into()),
    };
    let mut input = String::new();
    io::stdin().take(3_000_000).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let now = request["observed_at_utc"]
        .as_u64()
        .ok_or("observation time required")?;
    let events_json = match std::env::var("PURITY_REGTEST_EVENTS_PATH") {
        Ok(path) => std::fs::read_to_string(path)?,
        Err(_) => include_str!("../../../test-vectors/events.json").to_owned(),
    };
    let events: Value = serde_json::from_str(&events_json)?;
    let verification_time = if matches!(operation, "dispatch" | "crash_after_broadcast") {
        purity_wire::uint(&events[2]["event"]["created_at"])?.min(now)
    } else if matches!(
        operation,
        "record_peer_notice" | "load_peer_notice" | "reconcile_peer_notice"
    ) {
        purity_wire::uint(&events[0]["event"]["created_at"])?
    } else {
        now
    };
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .map_err(|_| "invalid event")?
                .as_bytes(),
            purity_wire::VerifyTime {
                now: verification_time,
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
    let first = agreement.validated().first();
    let second = agreement.validated().second();
    let electrum = |connection: &Value| -> Result<ElectrumBackend, Box<dyn std::error::Error>> {
        let profile = RegtestRuntimeProfile::parse(&fs::read(
            connection["profile_path"]
                .as_str()
                .ok_or("Electrum profile required")?,
        )?)?;
        Ok(ElectrumBackend::from_runtime_profile(
            connection["electrum_url"]
                .as_str()
                .ok_or("Electrum URL required")?,
            &profile,
        )?)
    };
    if matches!(operation, "dispatch" | "crash_after_broadcast") {
        let path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, path, false)?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("journal state missing")?;
        if state["ready_event"]["payload"]["sender_role"] != "Initiator" {
            return Err("wrong funding role".into());
        }
        let first_backend = electrum(&request["first_backend"])?;
        let second_backend = electrum(&request["second_backend"])?;
        let policy: LocalFundingQueuePolicy =
            serde_json::from_value(request["funding_policy"].clone())?;
        fixture_dispatch_gate::wait_for_fixture_signal(&request)?;
        let status = dispatch_queued_regtest_funding_with_electrum(
            &mut journal,
            &agreement,
            (&first_backend, &second_backend),
            &policy,
            |review| {
                request["approved_txid"] == review.txid.to_string()
                    && request["approved_wtxid"] == review.wtxid.to_string()
            },
        )?;
        if operation == "crash_after_broadcast"
            && status == FundingDispatchStatus::BroadcastAccepted
        {
            std::process::exit(82);
        }
        println!("{}", json!({"status":status}));
        return Ok(());
    }
    let initiator_ready = verify(6)?;
    let participant_ready = verify(7)?;
    let ready =
        agreement.validate_ready_pair(&initiator_ready, &participant_ready, verification_time)?;
    if operation == "record_peer_notice" || operation == "load_peer_notice" {
        let path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, path, false)?;
        let outpoint = if operation == "record_peer_notice" {
            let event = &request["notice"];
            let created = purity_wire::uint(&event["created_at"])?;
            let notice = purity_wire::verify(
                &serde_json::to_vec(event)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )?;
            Some(record_peer_second_funding_notice(
                &mut journal,
                &agreement,
                &notice,
                now,
            )?)
        } else {
            load_peer_second_funding_outpoint(&journal, &agreement)?
        };
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("journal state missing")?;
        println!(
            "{}",
            json!({
                "journal_revision":revision,
                "outpoint":outpoint.map(|v|v.to_string()),
                "second_chain_reorg_pending":state["watch_reorg_pending"]["second"] == true,
                "first_confirmation_block":state["peer_second_funding_confirmation"]["block_hash"],
            })
        );
        return Ok(());
    }
    if operation == "reconcile_peer_notice" || operation == "reconcile_funding" {
        let path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, path, false)?;
        let own = operation == "reconcile_funding";
        let connection = if own {
            &request["first_backend"]
        } else {
            &request["peer_second_backend"]
        };
        let backend = electrum(connection)?;
        if own {
            let status = reconcile_queued_regtest_funding(&mut journal, &agreement, &backend)?;
            println!("{}", json!({"status":status}));
            return Ok(());
        }
        let status = reconcile_peer_second_regtest_funding(&mut journal, &agreement, &backend)?;
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("journal state missing")?;
        println!(
            "{}",
            json!({
                "journal_revision":revision,
                "status":status,
                "first_confirmation_block":state["peer_second_funding_confirmation"]["block_hash"],
                "second_chain_reorg_pending":state["watch_reorg_pending"]["second"] == true,
            })
        );
        return Ok(());
    }
    let owner_key_last = if first.chain_profile == limits.base_chain_profile
        && second.chain_profile == limits.quote_chain_profile
    {
        10
    } else if first.chain_profile == limits.quote_chain_profile
        && second.chain_profile == limits.base_chain_profile
    {
        20
    } else {
        return Err("unsupported regtest fixture chain order".into());
    };
    if matches!(
        operation,
        "queue_cpfp" | "dispatch_cpfp" | "dispatch_cpfp_loop"
    ) {
        let trade_id = agreement.validated().trade_id();
        let journal_path = request["journal_path"]
            .as_str()
            .ok_or("journal path required")?;
        let mut journal = fixture_journal::open(&request, Path::new(journal_path), false)?;
        let max_fee_sat = request["cpfp_max_fee_sat"]
            .as_u64()
            .ok_or("CPFP max fee required")?;
        let min_fee_increment_sat = request["cpfp_min_fee_increment_sat"]
            .as_u64()
            .ok_or("CPFP fee increment required")?;
        if operation == "queue_cpfp" {
            let (revision, state) = journal.load(trade_id)?.ok_or("released state missing")?;
            let mut owner_key = [0u8; 32];
            owner_key[31] = owner_key_last;
            let txid = queue_regtest_funding_cpfp(
                &mut journal,
                trade_id,
                revision,
                &owner_key,
                LocalCpfpFeePolicy {
                    fee_sat: request["cpfp_fee_sat"]
                        .as_u64()
                        .ok_or("CPFP fee required")?,
                    max_fee_sat,
                    min_net_amount: request["cpfp_min_net_amount"]
                        .as_u64()
                        .ok_or("CPFP minimum net required")?,
                    min_fee_increment_sat,
                },
            )?;
            println!(
                "{}",
                json!({"cpfp_txid":txid.to_string(),"funding_txid":state["frozen_funding"]["txid"]})
            );
        } else {
            let policy = LocalCpfpDispatchPolicy {
                max_fee_sat,
                min_fee_increment_sat,
            };
            let backend = electrum(&request["first_backend"])?;
            if operation == "dispatch_cpfp_loop" {
                let mut statuses = Vec::new();
                run_regtest_funding_cpfp_loop(
                    &mut journal,
                    &agreement,
                    &backend,
                    policy,
                    Duration::from_millis(25),
                    |result| {
                        if let Ok(status) = result {
                            statuses.push(json!(status));
                            statuses.len() == 2
                        } else {
                            true
                        }
                    },
                )?;
                println!("{}", json!({"statuses":statuses}));
                return Ok(());
            }
            let status = dispatch_queued_regtest_funding_cpfp_with_electrum(
                &mut journal,
                &agreement,
                &backend,
                policy,
                |review| {
                    request["approved_txid"] == review.txid.to_string()
                        && request["approved_wtxid"] == review.wtxid.to_string()
                },
            )?;
            let (_, state) = journal.load(trade_id)?.ok_or("CPFP state missing")?;
            println!(
                "{}",
                json!({
                    "status":status,
                    "cpfp_confirmed_blocks":state["funding_cpfp_confirmed_blocks"],
                    "parent_confirmation_block":state["funding_confirmation"]["block_hash"],
                    "reorg_pending":state["watch_reorg_pending"]["first"] == true,
                })
            );
        }
        return Ok(());
    }
    let first_backend = electrum(&request["first_backend"])?;
    let second_backend = electrum(&request["second_backend"])?;
    if first_backend.bound_runtime_profile_id() != first.chain_profile
        || second_backend.bound_runtime_profile_id() != second.chain_profile
    {
        return Err("Electrum profile does not match the signed leg".into());
    }
    let funding: Transaction = deserialize(&hex::decode(
        request["candidate_raw"]
            .as_str()
            .ok_or("candidate required")?,
    )?)?;
    let intended = first_backend
        .observe_regtest_headers_at(&first.chain_profile, &[0, 1])
        .map_err(|error| format!("first Electrum observation: {error:?}"))?;
    let opposite = second_backend
        .observe_regtest_headers_at(&second.chain_profile, &[0, 1])
        .map_err(|error| format!("second Electrum observation: {error:?}"))?;
    let inputs = fixture_funding_inputs::checked_coinbase_inputs(
        &funding,
        &first_backend,
        &second_backend,
        &FundingInputPolicy {
            intended_path: &intended,
            opposite_path: &opposite,
            min_root_height: 0,
            min_root_depth: 101,
            now_utc: now,
            max_age_seconds: 30,
        },
    )?;
    let mut owner_bytes = [0u8; 32];
    owner_bytes[31] = owner_key_last;
    let owner = PublicKey::new(SecretKey::from_slice(&owner_bytes)?.public_key(&Secp256k1::new()));
    let owned_change = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash()?);
    let initiator_field = match agreement.validated().terms()["initiator_party"].as_str() {
        Some("maker") => "maker_pubkey",
        Some("taker") => "taker_pubkey",
        _ => return Err("initiator party required".into()),
    };
    let initiator = agreement.validated().terms()[initiator_field]
        .as_str()
        .ok_or("initiator identity required")?;
    let journal_path = request["journal_path"]
        .as_str()
        .ok_or("journal path required")?;
    let local_policy = LocalFundingRiskPolicy {
        max_own_amount: first.amount,
        min_root_depth: 101,
        min_first_confirmations: 1,
        min_first_chainwork_delta: 2,
        max_fee_sat: 1_000,
        max_tip_age_seconds: 30,
        min_refund_headroom_seconds: 300,
    };
    let funding_request = FirstFundingRequest {
        agreement: &agreement,
        ready: &ready,
        inputs: &inputs,
        funding: &funding,
        owned_change: &owned_change,
        local_identity: initiator,
        now_utc: inputs.checked_at_utc(),
        current_intended: &intended,
        current_opposite: &opposite,
        required_root_depth: 101,
        local_fee_cap: 1_000,
        local_policy: &local_policy,
        first_capabilities: first_backend.funding_capabilities(&intended)?,
        second_capabilities: second_backend.funding_capabilities(&opposite)?,
    };
    bind_first_regtest_funding(funding_request)?;
    let mut journal =
        fixture_journal::open(&request, Path::new(journal_path), operation == "stage")?;
    if operation == "release" {
        let (expected_revision, staged) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("staged state missing")?;
        let txid = funding.compute_txid();
        if staged["frozen_funding"]["txid"] != txid.to_string() {
            return Err("candidate does not match frozen funding".into());
        }
        let status = queue_regtest_frozen_funding(
            &mut journal,
            &agreement,
            (&first_backend, &second_backend),
            &LocalFundingQueuePolicy {
                inputs: vec![OwnedFundingInput {
                    outpoint: funding.input[0].previous_output,
                    pubkey: owner,
                }],
                change_pubkey: owner,
                risk: local_policy,
            },
        )?;
        if status != (FundingQueueStatus::Queued { txid }) {
            return Err(format!("funding release refused: {status:?}").into());
        }
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("released state missing")?;
        let action = journal
            .pending(agreement.validated().trade_id())?
            .into_iter()
            .find(|action| action.id == format!("funding:{txid}"))
            .ok_or("broadcast action missing")?;
        if revision != expected_revision + 1
            || state["funding_released"] != true
            || action.payload["raw_hex"] != state["frozen_funding"]["raw_hex"]
        {
            return Err("release journal mismatch".into());
        }
        println!(
            "{}",
            json!({
                "agreement_id":agreement.validated().agreement_id(),
                "funding_raw":action.payload["raw_hex"],
                "funding_txid":txid.to_string(),
                "journal_revision":revision,
            })
        );
        return Ok(());
    }
    let watch_plan = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "first":{
            "chain_profile":first.chain_profile,
            "script_pubkey":hex::encode(first.htlc.script_pubkey().as_bytes()),
            "from_height":"0",
            "from_block_hash":intended.block_hash_at(0).ok_or("first watch birthday")?.to_string(),
        },
        "second":{
            "chain_profile":second.chain_profile,
            "script_pubkey":hex::encode(second.htlc.script_pubkey().as_bytes()),
            "from_height":"0",
            "from_block_hash":opposite.block_hash_at(0).ok_or("second watch birthday")?.to_string(),
        },
    });
    journal.commit(
        agreement.validated().trade_id(),
        0,
        &json!({
            "ready_sent":true,
            "ready_event_id":initiator_ready.id(),
            "ready_event":initiator_ready.value(),
            "watch_installed":true,
            "watch_plan":watch_plan,
            "signed_agreement_transcript":{
                "version":"1",
                "verified_at_utc":now.to_string(),
                "future_tolerance_seconds":"0",
                "order":order.value(),
                "take":take.value(),
                "accept":accept.value(),
            },
            "recovery_only":false,
        }),
        &[Action {
            id: initiator_ready.id().into(),
            payload: json!({"type":"READY","event":initiator_ready.value()}),
        }],
    )?;
    let txid = stage_first_regtest_funding_with_backends(
        &mut journal,
        1,
        funding_request,
        &first_backend,
        &second_backend,
        &[owner_bytes],
        &owner_bytes,
    )?;
    let (revision, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or("staged state missing")?;
    if state["frozen_funding"]["txid"] != txid.to_string()
        || state["funding_released"] != false
        || state["watch_plan"]["agreement_id"] != agreement.validated().agreement_id()
    {
        return Err("frozen funding mismatch".into());
    }
    println!(
        "{}",
        json!({
            "agreement_id":agreement.validated().agreement_id(),
            "funding_txid":txid.to_string(),
            "journal_revision":revision,
            "watch_plan_persisted":true,
        })
    );
    Ok(())
}
