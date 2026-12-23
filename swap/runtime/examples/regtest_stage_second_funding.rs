// Public regtest fixture only: stages the second signed funding from Electrum observations.
#[path = "common/dispatch_gate.rs"]
mod fixture_dispatch_gate;
#[path = "common/funding_inputs.rs"]
mod fixture_funding_inputs;
#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{
    consensus::deserialize,
    hashes::{sha256, Hash},
    secp256k1::{Secp256k1, SecretKey},
    Amount, OutPoint, PublicKey, ScriptBuf, Transaction, TxOut, Txid,
};
use purity_chain_backends::{
    ElectrumBackend, FundingInputPolicy, RegtestRuntimeProfile, RegtestScriptSource,
};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    bind_second_regtest_funding, dispatch_queued_regtest_funding_cpfp_with_electrum,
    dispatch_queued_regtest_funding_with_electrum, queue_regtest_frozen_funding,
    queue_regtest_funding_cpfp, reconcile_peer_first_regtest_funding,
    reconcile_queued_regtest_funding, run_regtest_funding_cpfp_loop,
    stage_second_regtest_funding_with_backends, Action, FundingDispatchStatus, FundingQueueStatus,
    LocalCpfpDispatchPolicy, LocalCpfpFeePolicy, LocalFundingQueuePolicy, LocalFundingRiskPolicy,
    OwnedFundingInput, SecondFundingRequest,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read},
    path::Path,
    str::FromStr,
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
        Some("--reconcile-peer-first") => "reconcile_peer_first",
        Some("--queue-cpfp") => "queue_cpfp",
        Some("--dispatch-cpfp") => "dispatch_cpfp",
        Some("--dispatch-cpfp-loop") => "dispatch_cpfp_loop",
        Some("--crash-after-broadcast") => "crash_after_broadcast",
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
    let historical_time = if request["use_existing_ready"] == true
        || matches!(operation, "dispatch" | "crash_after_broadcast")
    {
        (0..3)
            .map(|index| purity_wire::uint(&events[index]["event"]["created_at"]))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .max()
            .filter(|time| *time <= now)
            .ok_or("invalid historical verification time")?
    } else {
        now
    };
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .map_err(|_| "invalid event")?
                .as_bytes(),
            purity_wire::VerifyTime {
                now: if index < 3 { historical_time } else { now },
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
        if state["ready_event"]["payload"]["sender_role"] != "Participant" {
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
    let ready = agreement.validate_ready_pair(&initiator_ready, &participant_ready, now)?;
    if operation == "reconcile_peer_first" || operation == "reconcile_funding" {
        let mut journal = fixture_journal::open(
            &request,
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            false,
        )?;
        let own = operation == "reconcile_funding";
        let connection = if own {
            &request["second_backend"]
        } else {
            &request["peer_first_backend"]
        };
        let backend = electrum(connection)?;
        if own {
            let status = reconcile_queued_regtest_funding(&mut journal, &agreement, &backend)?;
            let (_, state) = journal
                .load(agreement.validated().trade_id())?
                .ok_or("journal state missing")?;
            println!(
                "{}",
                json!({"status":status,
                    "second_chain_reorg_pending":state["watch_reorg_pending"]["second"] == true,
                    "first_confirmation_block":state["funding_confirmation"]["block_hash"],
                })
            );
            return Ok(());
        }
        let status = reconcile_peer_first_regtest_funding(&mut journal, &agreement, &backend)?;
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("journal state missing")?;
        println!(
            "{}",
            json!({
                "journal_revision":revision,
                "status":status,
                "first_confirmation_block":state["peer_first_funding_confirmation"]["block_hash"],
                "first_chain_reorg_pending":state["watch_reorg_pending"]["first"] == true,
            })
        );
        return Ok(());
    }
    let owner_key_last = if second.chain_profile == limits.base_chain_profile
        && first.chain_profile == limits.quote_chain_profile
    {
        10
    } else if second.chain_profile == limits.quote_chain_profile
        && first.chain_profile == limits.base_chain_profile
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
            let backend = electrum(&request["second_backend"])?;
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
                    "reorg_pending":state["watch_reorg_pending"]["second"] == true,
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
    let first_data = &request["first_funding"];
    let first_txid = Txid::from_str(
        first_data["txid"]
            .as_str()
            .ok_or("first funding txid required")?,
    )?;
    let first_vout = u32::try_from(first_data["vout"].as_u64().ok_or("first vout")?)?;
    let (first_path, first_output) = first_backend
        .observe_confirmed_htlc_output(
            OutPoint::new(first_txid, first_vout),
            None,
            &TxOut {
                value: Amount::from_sat(first.amount),
                script_pubkey: first.htlc.script_pubkey(),
            },
            agreement.validated().first_min_confirmations(),
            30,
        )
        .map_err(|error| format!("confirmed first funding: {error:?}"))?;
    let opposite = first_backend
        .observe_regtest_headers_at(
            &first.chain_profile,
            &[0, 1, first_output.inclusion().height],
        )
        .map_err(|error| format!("first Electrum observation: {error:?}"))?;
    if !opposite
        .tip_observation()
        .same_chain_state(first_path.tip_observation())
    {
        return Err("first funding tip changed".into());
    }
    let intended = second_backend
        .observe_regtest_headers_at(&second.chain_profile, &[0, 1])
        .map_err(|error| format!("second Electrum observation: {error:?}"))?;
    let inputs = fixture_funding_inputs::checked_coinbase_inputs(
        &funding,
        &second_backend,
        &first_backend,
        &FundingInputPolicy {
            intended_path: &intended,
            opposite_path: &opposite,
            min_root_height: 0,
            min_root_depth: 101,
            now_utc: now,
            max_age_seconds: 30,
        },
    )?;
    let mut notice_body = events[8]["event"].clone();
    notice_body
        .as_object_mut()
        .ok_or("notice body")?
        .remove("event_id");
    notice_body
        .as_object_mut()
        .ok_or("notice body")?
        .remove("signature");
    notice_body["payload"]["txid"] = first_txid.to_string().into();
    notice_body["payload"]["vout"] = first_vout.to_string().into();
    notice_body["payload"]["amount"] = first.amount.to_string().into();
    notice_body["payload"]["script_hash"] = sha256::Hash::hash(first.htlc.script().as_bytes())
        .to_string()
        .into();
    let initiator_is_maker = match agreement.validated().terms()["initiator_party"].as_str() {
        Some("maker") => true,
        Some("taker") => false,
        _ => return Err("initiator party required".into()),
    };
    let mut initiator_key = [0u8; 32];
    initiator_key[31] = if initiator_is_maker { 1 } else { 2 };
    let notice = if let Some(event) = request.get("first_notice") {
        purity_wire::verify(
            &purity_wire::canonical(event)?,
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )?
    } else {
        purity_wire::sign(
            notice_body,
            &initiator_key,
            &[0; 32],
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )?
    };
    let mut owner_bytes = [0u8; 32];
    owner_bytes[31] = owner_key_last;
    let owner = PublicKey::new(SecretKey::from_slice(&owner_bytes)?.public_key(&Secp256k1::new()));
    let owned_change = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash()?);
    let participant_field = if initiator_is_maker {
        "taker_pubkey"
    } else {
        "maker_pubkey"
    };
    let participant = agreement.validated().terms()[participant_field]
        .as_str()
        .ok_or("participant identity required")?;
    let journal_path = request["journal_path"]
        .as_str()
        .ok_or("journal path required")?;
    let local_policy = LocalFundingRiskPolicy {
        max_own_amount: second.amount,
        min_root_depth: 101,
        min_first_confirmations: agreement.validated().first_min_confirmations(),
        min_first_chainwork_delta: 2,
        max_fee_sat: 1_000,
        max_tip_age_seconds: 30,
        min_refund_headroom_seconds: 300,
    };
    let funding_request = SecondFundingRequest {
        agreement: &agreement,
        ready: &ready,
        first_notice: &notice,
        first_output: &first_output,
        inputs: &inputs,
        funding: &funding,
        owned_change: &owned_change,
        local_identity: participant,
        now_utc: inputs.checked_at_utc(),
        current_first: &opposite,
        current_second: &intended,
        required_root_depth: 101,
        min_first_confirmations: agreement.validated().first_min_confirmations(),
        local_fee_cap: 1_000,
        local_policy: &local_policy,
        first_capabilities: first_backend.funding_capabilities(&opposite)?,
        second_capabilities: second_backend.funding_capabilities(&intended)?,
    };
    bind_second_regtest_funding(funding_request)?;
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
            "from_block_hash":opposite.block_hash_at(0).ok_or("first watch birthday")?.to_string(),
        },
        "second":{
            "chain_profile":second.chain_profile,
            "script_pubkey":hex::encode(second.htlc.script_pubkey().as_bytes()),
            "from_height":"0",
            "from_block_hash":intended.block_hash_at(0).ok_or("second watch birthday")?.to_string(),
        },
    });
    let expected_revision = if request["use_existing_ready"] == true {
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("existing READY required")?;
        if state["watch_plan"] != watch_plan || state["ready_event"] != *participant_ready.value() {
            return Err("existing READY mismatch".into());
        }
        revision
    } else {
        journal.commit(
            agreement.validated().trade_id(),
            0,
            &json!({
                "ready_sent":true,
                "ready_event_id":participant_ready.id(),
                "ready_event":participant_ready.value(),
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
                id: participant_ready.id().into(),
                payload: json!({"type":"READY","event":participant_ready.value()}),
            }],
        )?;
        1
    };
    let txid = stage_second_regtest_funding_with_backends(
        &mut journal,
        expected_revision,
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
        || state["first_funding_notice_event_id"] != notice.id()
        || state["first_funding_outpoint"]["txid"] != first_txid.to_string()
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
